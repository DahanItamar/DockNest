import { createHash } from 'node:crypto';
import { db, audit, transaction } from '../db.js';
import { emit } from '../alerts/delivery.js';
import { keyRule } from '../../shared/key-rules.js';
import { FINGERPRINT, fingerprintKeyCheck } from './fingerprint.js';

const ACTOR = 'docknest', CHECK_SETTING = 'keys_fingerprint_check', LIMIT = 500;
export const MISSING_REASONS = Object.freeze(['not-included', 'not-copied', 'excluded', 'differs', 'not-in-package', 'unreadable']);
const LOCATION = /^(?:env:[^\0\r\n/]{1,256}|file:\/[^\0\r\n]{1,4095})$/;
const now = () => new Date().toISOString();
const atomic = fn => (db.isTransaction ? fn() : transaction(fn));
export const keyItem = (ruleId, location) => `${ruleId}@${location}`;
const isFile = item => item.startsWith('/');

export function cleanScan(scan) {
  if (!scan || typeof scan !== 'object' || !Array.isArray(scan.keys) || !Array.isArray(scan.files)) return null;
  const keys = new Map(), files = new Map();
  for (const item of scan.keys.slice(0, LIMIT)) {
    if (!item || !keyRule(item.rule) || typeof item.location !== 'string' || !LOCATION.test(item.location) || !FINGERPRINT.test(String(item.fingerprint))) continue;
    const proof = typeof item.inBackup === 'boolean' ? { inBackup: item.inBackup, ...(!item.inBackup && MISSING_REASONS.includes(item.reason) ? { reason: item.reason } : {}) } : {};
    keys.set(keyItem(item.rule, item.location), { rule: item.rule, location: item.location, fingerprint: item.fingerprint, ...proof });
  }
  for (const item of scan.files.slice(0, LIMIT)) {
    if (!item || typeof item.path !== 'string' || !LOCATION.test('file:' + item.path) || !FINGERPRINT.test(String(item.fingerprint))) continue;
    files.set(item.path, { path: item.path, fingerprint: item.fingerprint });
  }
  return { keys: [...keys.values()], files: [...files.values()] };
}

function takeRebaseline(siteId) {
  const check = fingerprintKeyCheck(), row = db.prepare('SELECT value FROM settings WHERE key=?').get(CHECK_SETTING);
  let stored = null; try { stored = JSON.parse(row?.value ?? 'null'); } catch {  }
  const save = value => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(CHECK_SETTING, JSON.stringify(value));
  if (stored?.check !== check || !Array.isArray(stored.pending)) {
    const rotated = typeof stored?.check === 'string';
    stored = { check, pending: db.prepare('SELECT site_id FROM app_keys UNION SELECT site_id FROM config_fingerprints').all().map(item => item.site_id) };
    save(stored);
    if (rotated) audit(ACTOR, 'keys.rebaselined', null, { apps: stored.pending.length });
  }
  if (!stored.pending.includes(siteId)) return false;
  save({ check, pending: stored.pending.filter(item => item !== siteId) });
  return true;
}

const chainOf = backupId => { try { return JSON.parse(db.prepare('SELECT manifest FROM backups WHERE id=?').get(backupId)?.manifest ?? 'null')?.chain?.id ?? null; } catch { return null; } };
const carried = (row, item, backup) => backup.backupKind === 'incremental' && item.reason === 'not-in-package' && Boolean(row?.in_backup) && row.fingerprint === item.fingerprint && Boolean(backup.chainId) && chainOf(row.in_backup) === backup.chainId;

function recordKeys(siteId, keys, { backup, at, rebaseline }) {
  const rows = new Map(db.prepare('SELECT * FROM app_keys WHERE site_id=?').all(siteId).map(row => [keyItem(row.rule_id, row.location), row]));
  for (const item of keys) {
    const name = keyItem(item.rule, item.location), row = rows.get(name); rows.delete(name);
    const changed = Boolean(row) && !rebaseline && row.fingerprint !== item.fingerprint;
    let inBackup = row && !changed ? row.in_backup : null;
    if (backup) inBackup = item.inBackup === true || carried(row, item, backup) ? backup.id : null;
    if (!row) db.prepare('INSERT INTO app_keys(site_id,rule_id,location,fingerprint,in_backup,verified_test_id,first_seen_at,changed_at) VALUES(?,?,?,?,?,NULL,?,NULL)').run(siteId, item.rule, item.location, item.fingerprint, inBackup, at);
    else db.prepare('UPDATE app_keys SET fingerprint=?,in_backup=?,verified_test_id=?,changed_at=? WHERE site_id=? AND rule_id=? AND location=?')
      .run(item.fingerprint, inBackup, changed ? null : row.verified_test_id, changed ? at : row.changed_at, siteId, row.rule_id, row.location);
  }
  for (const row of rows.values()) db.prepare('DELETE FROM app_keys WHERE site_id=? AND rule_id=? AND location=?').run(siteId, row.rule_id, row.location);
}

function recordItems(siteId, items, { at, rebaseline, trust, trusted }) {
  const rows = new Map(db.prepare('SELECT * FROM config_fingerprints WHERE site_id=?').all(siteId).map(row => [row.item, row]));
  for (const [item, fingerprint] of items) {
    const row = rows.get(item); rows.delete(item);
    if (trusted(item)) {
      db.prepare('INSERT INTO config_fingerprints(site_id,item,fingerprint,known_good,known_good_source,known_good_at,first_seen_changed_at,alerted_fingerprint) VALUES(?,?,?,?,?,?,NULL,NULL) ON CONFLICT(site_id,item) DO UPDATE SET fingerprint=excluded.fingerprint,known_good=excluded.known_good,known_good_source=excluded.known_good_source,known_good_at=excluded.known_good_at,first_seen_changed_at=NULL,alerted_fingerprint=NULL')
        .run(siteId, item, fingerprint, fingerprint, trust.source, at);
      continue;
    }
    if (!row) { db.prepare("INSERT INTO config_fingerprints(site_id,item,fingerprint,known_good,known_good_source,known_good_at,first_seen_changed_at,alerted_fingerprint) VALUES(?,?,?,?,'baseline',?,NULL,NULL)").run(siteId, item, fingerprint, fingerprint, at); continue; }
    if (rebaseline) {
      const good = row.fingerprint === row.known_good;
      db.prepare('UPDATE config_fingerprints SET fingerprint=?,known_good=?,alerted_fingerprint=? WHERE site_id=? AND item=?').run(fingerprint, good ? fingerprint : row.known_good, good ? null : fingerprint, siteId, item);
      continue;
    }
    const good = fingerprint === row.known_good;
    db.prepare('UPDATE config_fingerprints SET fingerprint=?,first_seen_changed_at=?,alerted_fingerprint=? WHERE site_id=? AND item=?')
      .run(fingerprint, good ? null : row.first_seen_changed_at ?? at, good ? null : row.alerted_fingerprint, siteId, item);
  }
  for (const row of rows.values()) db.prepare('DELETE FROM config_fingerprints WHERE site_id=? AND item=?').run(siteId, row.item);
  const changed = db.prepare('SELECT item,fingerprint,alerted_fingerprint FROM config_fingerprints WHERE site_id=? AND fingerprint<>known_good ORDER BY item').all(siteId);
  if (!changed.some(row => row.alerted_fingerprint !== row.fingerprint)) return null;
  db.prepare('UPDATE config_fingerprints SET alerted_fingerprint=fingerprint WHERE site_id=? AND fingerprint<>known_good').run(siteId);
  return changed;
}

function itemNames(items) {
  const files = [], keys = new Set();
  for (const item of items) {
    if (isFile(item)) files.push(item);
    else { const rule = keyRule(item.slice(0, item.indexOf('@'))); if (rule) keys.add(rule.name ?? rule.path); }
  }
  return { files: files.slice(0, 50), keys: [...keys].slice(0, 50) };
}
function alertChanged(siteId, changed) {
  const names = itemNames(changed.map(row => row.item));
  audit(ACTOR, 'config.changed', siteId, names);
  const site = db.prepare('SELECT s.name AS site,s.server_id,v.name AS server FROM sites s JOIN servers v ON v.id=s.server_id WHERE s.id=?').get(siteId);
  if (!site) return;
  const set = createHash('sha256').update(changed.map(row => `${row.item}\0${row.fingerprint}`).join('\n')).digest('hex').slice(0, 32);
  try { emit({ type: 'config.changed', key: `occ:config-changed:${siteId}:${set}`, siteId, serverId: site.server_id, siteName: site.site, serverName: site.server }); }
  catch (error) { console.error(`Configuration change alert could not be queued: ${error.code ?? error.name}`); }
}

export function recordScan(siteId, raw, { backup = null, trust = null, at = now() } = {}) {
  const scan = cleanScan(raw);
  if (!scan) return false;
  return atomic(() => {
    if (trust?.blocked?.()) throw Object.assign(new Error('This app is busy. Try again when its job finishes.'), { status: 409, code: 'SITE_BUSY' });
    const rebaseline = takeRebaseline(siteId), trusted = item => Boolean(trust) && (!trust.only || trust.only(item));
    recordKeys(siteId, scan.keys, { backup, at, rebaseline: rebaseline || Boolean(trust?.rekey) });
    const items = [...scan.files.map(file => [file.path, file.fingerprint]), ...scan.keys.map(key => [keyItem(key.rule, key.location), key.fingerprint])];
    const changed = recordItems(siteId, items, { at, rebaseline, trust, trusted });
    if (changed) alertChanged(siteId, changed);
    if (trust) audit(trust.actor, 'config.known_good', siteId, { source: trust.source, ...itemNames(items.map(([item]) => item).filter(trusted).sort()) });
    return true;
  });
}

export function markVerified(siteId, testId, keys) {
  for (const key of keys) db.prepare('UPDATE app_keys SET verified_test_id=? WHERE site_id=? AND rule_id=? AND location=? AND fingerprint=?').run(testId, siteId, key.rule, key.location, key.fingerprint);
}
