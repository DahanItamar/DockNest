import { db, parse } from '../db.js';
import { backupLayout } from '../backup-layout.js';
import { backupVerification, TEST_METHOD } from '../recovery-evidence.js';
import { targetOptions } from '../storage.js';
import { selfBackupConfig } from '../self-backup.js';
import { emergencyStatus } from '../emergency/keys.js';
import { activeEmergencyKey, emergencyKits } from '../emergency/kits.js';
import { appsWithLoginNotes, openLoginNotes } from './login-notes.js';
import { serverLinksView } from '../server-links.js';
import { keysInBackup, keysView, MISSING_TEXT } from '../keys-safe/padlock.js';
import { RESTORE_REFUSALS } from '../restore-outcome.js';
import { neverRestores } from '../runtime.js';
import { recoveryBySite } from '../restore-tests/views.js';
import { loadChain, verifyChainLinks, ChainError } from '../incremental.js';
import { goodPath, verifiedCopies } from '../artifact-journal.js';
import { excludedFrom, recoveryJobs, restorableLocks } from '../engine.js';
import { leftOutFolders, MOUNT_MODES } from '../mount-choices.js';
import { notesByApp } from '../app-notes.js';

const json = (text, fallback) => { try { return text ? JSON.parse(text) : fallback; } catch { return fallback; } };
export function locationOf(stored) {
  const match = /^(sftp|s3|rclone|folder):([^:]+):(.+)$/.exec(String(stored ?? ''));
  return match && match[2] !== 'env' ? { targetId: match[2], path: match[3] } : null;
}

export const runbookState = () => db.prepare('SELECT * FROM runbook_state WHERE id=1').get() ?? { digest: null, parts: null, made_at: null, made_by: null, notes: '' };

function storageTarget(row, logins) {
  const settings = json(db.prepare('SELECT settings FROM storage_target_settings WHERE target_id=?').get(row.id)?.settings, null);
  if (row.auth_type === 'rclone') return { id: row.id, name: row.name, mode: 'rclone', backend: settings?.backend ?? '', ...(settings?.backend === 'smb' ? { share: settings.share ?? '', server: settings.host ?? '', ...(settings.port ? { serverPort: settings.port } : {}), ...(settings.domain ? { domain: settings.domain } : {}) } : {}), root: row.root };
  if (row.auth_type === 'local') return { id: row.id, name: row.name, mode: 'folder', folder: settings?.path ?? '', root: row.root };
  const mode = row.auth_type === 's3-access-key' ? 's3' : 'sftp';
  const base = mode === 's3'
    ? { id: row.id, name: row.name, mode, endpoint: settings?.endpoint ?? '', region: settings?.region ?? '', bucket: settings?.bucket ?? '', pathStyle: Boolean(settings?.pathStyle), root: row.root }
    : { id: row.id, name: row.name, mode, host: row.host, port: row.port, username: row.username, hostKey: row.host_key, auth: row.auth_type === 'password' ? 'password' : 'key', root: row.root };
  if (!logins) return base;
  const opened = targetOptions(row.id);
  return mode === 's3' ? { ...base, accessKeyId: opened.accessKeyId, secretAccessKey: opened.secretAccessKey } : { ...base, ...(opened.password ? { password: opened.password } : { privateKey: opened.privateKey }) };
}

function usableFiles(backupId) {
  try {
    return verifyChainLinks(loadChain(backupId)).map(member => {
      const main = goodPath(member);
      if (!main || db.prepare('SELECT 1 FROM retention_operations WHERE backup_id=?').get(member.id)) throw new ChainError(member.id);
      const copies = verifiedCopies(member.id), kept = [...(main === member.path ? [{ role: 'main', path: main }] : []), ...copies.map(copy => ({ role: 'copy', path: copy.path, leaving: copy.delete_state !== null }))]
        .map(file => ({ ...file, location: locationOf(file.path) })).filter(file => file.location && db.prepare('SELECT 1 FROM storage_targets WHERE id=?').get(file.location.targetId));
      return { location: kept[0]?.location ?? null, places: kept.filter((file, index) => !index || !file.leaving).map(file => ({ role: file.role, targetId: file.location.targetId })) };
    });
  } catch (error) { if (error instanceof ChainError) return null; throw error; }
}

function dumpedContainers(manifest) {
  const names = new Map((manifest.containers ?? []).map(container => [container.id, String(container.name ?? '').replace(/^\//, '')]));
  return (manifest.consistency?.services ?? []).filter(item => item?.method === 'online logical dump' && names.has(item.container)).map(item => names.get(item.container));
}

function newestUsable(siteId) {
  const ids = db.prepare('SELECT id FROM backups WHERE site_id=? ORDER BY captured_at DESC,rowid DESC').all(siteId).map(row => row.id);
  for (const [skipped, backupId] of ids.entries()) {
    const files = usableFiles(backupId);
    if (files) return { backup: { ...describeBackup(backupId, files.map(file => file.location)), places: files.map(file => file.places), ...backupKeys(siteId, backupId), newest: skipped === 0 }, unusable: false };
  }
  return { backup: null, unusable: ids.length > 0 };
}

function backupKeys(siteId, backupId) {
  const keys = keysInBackup(siteId, loadChain(backupId).map(member => ({ id: member.id, capturedAt: member.captured_at }))), name = key => (key.app ? `${key.name} (${key.app})` : key.name), counted = (...states) => keys.filter(key => states.includes(key.status)).length;
  return {
    keys: { inBackup: counted('in-backup', 'verified'), verified: counted('verified'), total: keys.length },
    keyGaps: [
      ...keys.filter(key => key.status === 'missing').map(key => `the key ${name(key)} is not in this backup. ${key.reasonCode === 'older' ? 'This backup did not prove it.' : MISSING_TEXT[key.reasonCode]}`),
      ...keys.filter(key => key.status === 'changed').map(key => `the key ${name(key)} changed or was first seen after this backup. Make a new backup.`),
    ],
  };
}

function outsideOf(manifest) {
  const excluded = excludedFrom(manifest);
  if (!Array.isArray(excluded) || !excluded.every(item => typeof item?.path === 'string' && ['undefined', 'boolean'].includes(typeof item.requiredForRestore))) return null;
  const whole = leftOutFolders(manifest), temporary = whole.filter(item => item.mode === 'temporary'), volumes = whole.filter(item => item.mode === 'external' && item.volume);
  return { required: excluded.filter(item => item.requiredForRestore).map(item => item.path), other: excluded.filter(item => !item.requiredForRestore && !temporary.some(folder => folder.path === item.path)).map(item => item.path), ...(temporary.length ? { temporary } : {}), ...(volumes.length ? { volumes } : {}) };
}

function refusalOf(manifest, chainLength) {
  if (neverRestores(manifest.runtime, { containers: manifest.containers?.length ?? 0, chainLength })) return 'unsupported';
  return RESTORE_REFUSALS.has(manifest.automaticRestore) ? manifest.automaticRestore : null;
}

function describeBackup(backupId, files) {
  const row = db.prepare('SELECT id,captured_at,manifest FROM backups WHERE id=?').get(backupId);
  const manifest = json(row.manifest, {}), evidence = Object.values(backupVerification(row.id)).find(item => item.method === TEST_METHOD && item.status === 'passed');
  const location = files.at(-1), chained = files.length > 1, whole = files.every(Boolean);
  return {
    id: row.id, capturedAt: row.captured_at, location, fileName: location ? location.path.split('/').at(-1) : null,
    chain: chained && whole ? files : null, chainBroken: chained && !whole,
    outside: outsideOf(manifest), refused: refusalOf(manifest, files.length), runtime: manifest.runtime ?? null, idMap: manifest.idMap ?? null,
    containers: (manifest.containers ?? []).map(container => ({ name: String(container.name ?? '').replace(/^\//, ''), image: container.image, mounts: (container.mounts ?? []).map(mount => ({ type: mount.type, destination: mount.destination, ...(MOUNT_MODES.includes(mount.leftOut) ? { leftOut: mount.leftOut } : {}) })) })),
    dumps: dumpedContainers(manifest),
    verified: evidence ? { at: evidence.checkedAt, source: evidence.sourceRole === 'copy' ? 'copy' : 'main' } : null,
  };
}

const appLinks = servers => servers.flatMap(server => serverLinksView(server.id).links ?? []);

function appKeys(siteId) {
  return { keyGaps: keysView(siteId).changed.length ? ['its Compose, env or settings files changed since they were marked known-good. Check them before you restore.'] : [] };
}

export function loadInventory({ logins = false, digestOnly = false } = {}) {
  const servers = db.prepare('SELECT id,name,host,port,note FROM servers ORDER BY created_at,id').all();
  const serverById = new Map(servers.map(server => [server.id, server]));
  const noted = appsWithLoginNotes(), notes = logins ? openLoginNotes() : new Map();
  const defaultTarget = db.prepare("SELECT value FROM settings WHERE key='backup_storage_target'").get()?.value ?? null;
  const times = recoveryBySite(), appNotes = notesByApp();
  const apps = db.prepare('SELECT * FROM sites WHERE id NOT IN (SELECT site_id FROM site_archives) ORDER BY created_at,id').all().map(parse).filter(site => serverById.has(site.server_id)).map(site => {
    const config = site.config ?? {}, policy = db.prepare('SELECT enabled,schedule,timezone FROM policies WHERE site_id=?').get(site.id);
    const locks = recoveryJobs(site.id);
    const test = db.prepare('SELECT result,finished_at FROM restore_tests WHERE site_id=? AND result IS NOT NULL ORDER BY finished_at DESC,id DESC LIMIT 1').get(site.id);
    return {
      id: site.id, name: site.name, serverId: site.server_id, kind: config.kind === 'static' ? 'static' : config.composeFiles?.length ? 'compose' : 'container',
      folder: backupLayout(serverById.get(site.server_id), site)[1],
      domains: config.domains ?? [], containers: config.containers ?? [], composeFiles: config.composeFiles ?? [], configFiles: config.configFiles ?? [], documentRoot: config.documentRoot ?? null,
      services: (config.services ?? []).map(service => ({ container: service.container, engine: service.engine, sqliteFiles: service.sqliteFiles ?? [] })),
      runtime: config.runtime ?? null,
      mainTargetId: db.prepare('SELECT main_target_id FROM site_storage WHERE site_id=?').get(site.id)?.main_target_id ?? defaultTarget,
      copyTargetIds: db.prepare('SELECT target_id FROM site_storage_copies WHERE site_id=? ORDER BY target_id').all(site.id).map(row => row.target_id),
      schedule: policy ? { enabled: Boolean(policy.enabled), schedule: policy.schedule, timezone: policy.timezone } : null,
      lastTest: test ? { result: test.result, finishedAt: test.finished_at } : null,
      recoveryTime: times.has(site.id) ? (({ seconds, provenAt, stale, mayBeLow }) => ({ seconds, provenAt, stale, mayBeLow }))(times.get(site.id)) : null,
      ...(digestOnly ? {} : { ...newestUsable(site.id), locked: locks.length > 0, restorableElsewhere: restorableLocks(locks), ...appKeys(site.id) }),
      ...(appNotes.has(site.id) ? { note: appNotes.get(site.id) } : {}),
      hasLoginNote: noted.has(site.id), ...(logins && notes.has(site.id) ? { loginNote: notes.get(site.id) } : {}),
    };
  });
  const kit = db.prepare("SELECT path,finished_at FROM manager_backups WHERE status='completed' ORDER BY rowid DESC LIMIT 1").get();
  const selfBackup = selfBackupConfig(), key = activeEmergencyKey();
  const emergencyKitLocations = key ? emergencyKits().filter(item => item.keyId === key.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(item => { const location = locationOf(item.path), tool = item.tool && locationOf(item.tool.path); return location && { ...location, ...(tool && /^[a-f0-9]{64}$/.test(item.tool.sha256) ? { tool: { path: tool.path, sha256: item.tool.sha256 } } : {}) }; }).filter(Boolean) : [];
  return {
    servers, apps, links: digestOnly ? [] : appLinks(servers), defaultTarget,
    storage: db.prepare('SELECT * FROM storage_targets ORDER BY created_at,id').all().map(row => storageTarget(row, logins)),
    selfBackup: { schedule: selfBackup ? { enabled: Boolean(selfBackup.enabled), schedule: selfBackup.schedule, timezone: selfBackup.timezone } : null, kit: kit ? { location: locationOf(kit.path), finishedAt: kit.finished_at } : null, emergencyKits: emergencyKitLocations },
    emergency: emergencyStatus(), notes: runbookState().notes,
  };
}
