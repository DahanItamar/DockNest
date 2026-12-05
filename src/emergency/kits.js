import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { db, audit, transaction } from '../db.js';
import { digest } from '../crypto.js';
import { backupRoot, emergencyKitFilename } from '../backup-layout.js';
import { managerBackupDirectory, storageJoin, makeDirectory, publishVerified, storedHash, removeFile, targetOptions, targetPrefix, storageKeepsFiles } from '../storage.js';
import { seal, packKit } from './envelope.js';
import { emergencyToolSource } from './bundle.js';

const SETTING = 'emergency_kits', TOOL = 'emergency-open.js';
export const activeEmergencyKey = () => db.prepare('SELECT * FROM emergency_keys WHERE retired_at IS NULL').get() ?? null;
export function emergencyKits() {
  try { const list = JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(SETTING)?.value ?? '[]'); return Array.isArray(list) ? list : []; } catch { return []; }
}
const changeKits = change => transaction(() => db.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(SETTING, JSON.stringify(change(emergencyKits()))));

function validPath(record) {
  const selected = targetOptions(record.targetId), directory = targetPrefix(selected) + backupRoot(selected.root) + '/docknest-recovery/emergency/';
  return typeof record.path === 'string' && record.path.startsWith(directory) && /^emergency_[a-f0-9]{16}_[0-9TZ_-]+--[0-9a-f-]{36}\.dkem$/.test(record.path.slice(directory.length));
}
async function removeKit(record) {
  if (!validPath(record)) throw new Error('Invalid emergency kit path');
  for (const file of [record.path + '.partial', record.path]) try { await removeFile(file); } catch (error) { if (error.code !== 2 && error.code !== 'ENOENT') throw error; }
  changeKits(list => list.filter(item => item.path !== record.path));
}

async function publishTool(directory, file, sha256) {
  const published = storageJoin(directory, TOOL);
  let current = null;
  try { current = await storedHash(published); } catch {  }
  if (current === sha256) return published;
  if (storageKeepsFiles(published)) {
    if (current === null) try { await publishVerified(file, published, sha256); return published; } catch {  }
    const versioned = storageJoin(directory, TOOL.replace(/\.js$/, '-' + sha256.slice(0, 12) + '.js'));
    try { if (await storedHash(versioned) === sha256) return versioned; } catch {  }
    try { await publishVerified(file, versioned, sha256); return versioned; } catch {  }
    const fresh = storageJoin(directory, TOOL.replace(/\.js$/, '-' + sha256.slice(0, 12) + '-' + randomUUID().slice(0, 8) + '.js'));
    await publishVerified(file, fresh, sha256); return fresh;
  }
  for (const name of [published, published + '.partial']) try { await removeFile(name); } catch {  }
  await publishVerified(file, published, sha256);
  return published;
}

export async function writeEmergencyKit({ run, kit, passphrase, keyId, targetIds, temporary, release }) {
  const key = activeEmergencyKey();
  if (!key) return 0;
  const createdAt = new Date().toISOString(), sealed = seal(packKit({ kit, passphrase }), { publicKey: Buffer.from(key.public_key, 'base64url'), createdAt, release });
  const file = join(temporary, 'emergency.dkem'), tool = join(temporary, TOOL), toolBytes = emergencyToolSource();
  await writeFile(file, sealed, { mode: 0o600, flag: 'wx' }); await writeFile(tool, toolBytes, { mode: 0o600, flag: 'wx' });
  let written = 0;
  for (const targetId of targetIds) {
    try {
      const directory = storageJoin(managerBackupDirectory(targetId, keyId), 'emergency'), published = storageJoin(directory, emergencyKitFilename(key.digest, run.id, new Date(createdAt)));
      await makeDirectory(directory); await publishVerified(file, published, digest(sealed));
      const toolPath = await publishTool(directory, tool, digest(toolBytes));
      changeKits(list => [...list.filter(item => item.path !== published), { keyId: key.id, targetId, path: published, createdAt, tool: { path: toolPath, sha256: digest(toolBytes) } }]);
      audit('worker', 'emergency.kit_written', run.id, { targetId }); written++;
      for (const older of emergencyKits().filter(item => item.keyId === key.id && item.targetId === targetId && item.path !== published && !storageKeepsFiles(item.path))) try { await removeKit(older); } catch {  }
    } catch { audit('worker', 'emergency.kit_failed', run.id, { targetId }); }
  }
  return written;
}

export async function deleteOldEmergencyKits(actor) {
  const active = activeEmergencyKey();
  let deleted = 0, failed = 0;
  for (const record of emergencyKits().filter(item => item.keyId !== active?.id)) try { await removeKit(record); deleted++; } catch { failed++; }
  audit(actor, 'emergency.old_kits_deleted', null, { deleted, failed });
  return { deleted, failed };
}
