import { hkdfSync, createHmac, randomUUID } from 'node:crypto';
import { db } from '../db.js';
import { key } from '../crypto.js';
import { KEY_RULES } from '../../shared/key-rules.js';

const INFO = 'docknest key fingerprint v1', CHECK = 'docknest key fingerprint check v1';
export const FINGERPRINT = /^[0-9a-f]{32}$/;
export function installId() {
  db.prepare("INSERT INTO settings(key,value) VALUES('install_id',?) ON CONFLICT(key) DO NOTHING").run(randomUUID());
  return db.prepare("SELECT value FROM settings WHERE key='install_id'").get().value;
}
export const fingerprintKey = (serverId = null) => Buffer.from(hkdfSync('sha256', key(), installId(), serverId === null ? INFO : `${INFO}\0${serverId}`, 32));
export const fingerprintKeyCheck = (serverId = null) => createHmac('sha256', fingerprintKey(serverId)).update(CHECK).digest('hex').slice(0, 32);
export const keysRequest = (serverId, extra = {}) => ({ fingerprintKey: fingerprintKey(serverId).toString('base64'), rules: KEY_RULES, ...extra });
