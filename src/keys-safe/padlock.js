import { db } from '../db.js';
import { keyRule } from '../../shared/key-rules.js';

export const MISSING_TEXT = Object.freeze({
  'not-included': 'The file is not one of the files this app backs up.',
  'not-copied': 'DockNest never copies this mount, because it holds passwords or keys.',
  excluded: 'The file is in a path this app leaves out of its backups.',
  differs: 'The key changed while the backup ran.',
  'not-in-package': 'The key was not found in the backup.',
  unreadable: 'DockNest could not read the key from the backup.',
  'no-backup': 'This app has no backup yet.',
  older: 'The newest backup did not prove this key.',
});
const short = fingerprint => fingerprint.slice(0, 8);
const missing = code => ({ status: 'missing', reasonCode: code, reason: MISSING_TEXT[code] });

function keyStatus(row, latest, proofs) {
  if (latest && row.in_backup === latest.id) return { status: row.verified_test_id ? 'verified' : 'in-backup' };
  if (!latest) return missing('no-backup');
  const proof = proofs.get(`${row.rule_id}@${row.location}`), since = row.changed_at ?? row.first_seen_at;
  if (proof?.fingerprint === row.fingerprint) return missing(MISSING_TEXT[proof.reason] ? proof.reason : 'older');
  if (since > latest.captured_at) return { status: 'changed', changedAt: since };
  return missing('older');
}

export function keysInBackup(siteId, members) {
  const keys = db.prepare('SELECT rule_id,location,fingerprint,in_backup,verified_test_id,COALESCE(changed_at,first_seen_at) AS since FROM app_keys WHERE site_id=? ORDER BY rule_id,location').all(siteId);
  if (!keys.length) return [];
  const newestFirst = [...members].reverse(), read = db.prepare("SELECT json_extract(manifest,'$.keys') AS keys FROM backups WHERE id=?");
  const proofs = newestFirst.map(member => { try { const found = JSON.parse(read.get(member.id)?.keys ?? '[]'); return Array.isArray(found) ? found : []; } catch { return []; } });
  const statusOf = key => {
    if (members.some(member => member.id === key.in_backup)) return { status: key.verified_test_id && key.in_backup === newestFirst[0].id ? 'verified' : 'in-backup' };
    let reasonCode = 'older';
    for (const found of proofs) {
      const proof = found.find(item => item?.rule === key.rule_id && item.location === key.location);
      if (proof?.fingerprint !== key.fingerprint) return key.since > newestFirst[0].capturedAt ? { status: 'changed' } : { status: 'missing', reasonCode };
      if (proof.inBackup === true) return { status: 'in-backup' };
      reasonCode = MISSING_TEXT[proof.reason] ? proof.reason : 'older';
      if (reasonCode !== 'not-in-package') break;
    }
    return { status: 'missing', reasonCode };
  };
  return keys.map(key => { const rule = keyRule(key.rule_id); return { name: rule ? rule.name ?? rule.path : key.rule_id, app: rule?.app ?? null, ...statusOf(key) }; });
}
export const keyMissing = (siteId, members) => keysInBackup(siteId, members).some(key => key.status === 'missing');

export function keysView(siteId) {
  const rows = db.prepare('SELECT * FROM app_keys WHERE site_id=? ORDER BY rule_id,location').all(siteId);
  const items = db.prepare('SELECT item,fingerprint,known_good,known_good_source,known_good_at,first_seen_changed_at FROM config_fingerprints WHERE site_id=? ORDER BY item').all(siteId);
  const latest = db.prepare('SELECT id,captured_at,manifest FROM backups WHERE site_id=? AND verified=1 ORDER BY captured_at DESC,id DESC LIMIT 1').get(siteId) ?? null;
  let proofs = new Map();
  try { proofs = new Map((JSON.parse(latest?.manifest ?? '{}').keys ?? []).map(proof => [`${proof.rule}@${proof.location}`, proof])); } catch {  }
  const tested = id => (id ? db.prepare('SELECT finished_at FROM restore_tests WHERE id=?').get(id)?.finished_at ?? null : null);
  const keys = rows.map(row => {
    const rule = keyRule(row.rule_id);
    return { ruleId: row.rule_id, app: rule?.app ?? null, name: rule ? rule.name ?? rule.path : row.rule_id, location: row.location, fingerprint: short(row.fingerprint), backupId: row.in_backup, ...keyStatus(row, latest, proofs), ...(row.verified_test_id && latest && row.in_backup === latest.id ? { verifiedTestId: row.verified_test_id, verifiedAt: tested(row.verified_test_id) } : {}) };
  });
  const changed = items.filter(item => item.fingerprint !== item.known_good).map(item => ({ item: item.item, kind: item.item.startsWith('/') ? 'file' : 'key', firstSeenAt: item.first_seen_changed_at }));
  const state = keys.some(key => key.status === 'missing') ? 'red' : keys.some(key => key.status === 'changed') || changed.length ? 'amber' : keys.length ? 'green' : 'none';
  const knownGood = items.filter(item => item.fingerprint === item.known_good).sort((a, b) => b.known_good_at.localeCompare(a.known_good_at))[0];
  return { state, keys, changed, knownGood: knownGood ? { at: knownGood.known_good_at, source: knownGood.known_good_source } : null };
}
