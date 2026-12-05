import { FINGERPRINT, keysRequest, fingerprintKeyCheck } from './fingerprint.js';
import { keyRule } from '../../shared/key-rules.js';

export function provenKeys(manifestText) {
  let manifest = {};
  try { manifest = JSON.parse(manifestText || '{}') ?? {}; } catch { return { keys: [], comparable: false }; }
  const keys = (Array.isArray(manifest.keys) ? manifest.keys : []).filter(key => key?.inBackup === true && keyRule(key.rule) && typeof key.location === 'string' && FINGERPRINT.test(String(key.fingerprint))).map(({ rule, location, fingerprint }) => ({ rule, location, fingerprint }));
  const serverId = typeof manifest.keysServerId === 'string' ? manifest.keysServerId : null;
  return { keys, serverId, comparable: Boolean(serverId) && manifest.keysCheck === fingerprintKeyCheck(serverId) };
}
export const KEY_CHANGED_CHECK = Object.freeze({ name: 'App keys', kind: 'keys', target: null, status: 'skipped', detail: "Can't compare: the fingerprint key changed since this backup." });
export const restoredKeysRequest = (proven, serverId) => keysRequest(serverId, { expect: proven.map(({ rule, location }) => ({ rule, location })) });
export function compareRestoredKeys(proven, answered) {
  if (!Array.isArray(answered)) return { check: { name: 'App keys', kind: 'keys', target: null, status: 'skipped', detail: 'The keys of the restored copy could not be read.' }, verified: [], failed: false };
  const found = new Map(answered.filter(item => item && typeof item.rule === 'string' && typeof item.location === 'string').map(item => [`${item.rule}@${item.location}`, item.fingerprint]));
  const matched = proven.filter(key => found.get(`${key.rule}@${key.location}`) === key.fingerprint);
  if (matched.length !== proven.length) return { check: { name: 'App keys', kind: 'keys', target: null, status: 'failed', detail: 'An app key in the restored copy is missing or differs from the backup.' }, verified: [], failed: true };
  return { check: { name: 'App keys', kind: 'keys', target: null, status: 'passed', detail: `${matched.length} key${matched.length === 1 ? '' : 's'} match the backup` }, verified: matched, failed: false };
}
