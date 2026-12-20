import { randomBytes, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { db, audit, transaction } from '../db.js';
import { key } from '../crypto.js';

export const TOKEN_LIMITS = Object.freeze({ maxActive: 25, maxApps: 50, minDays: 1, maxDays: 365, defaultDays: 90, presets: Object.freeze([30, 90, 365]), nameMax: 60, reminderDays: 7 });
export const ACTIONS = Object.freeze(['backup', 'restore-test']);
export const AUTOMATION_LIMITS = Object.freeze({ requestsPerMinute: 30, triggersPerHour: 12 });
const TOKEN = /^dnt_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/;
const DAY_MS = 86_400_000;
const httpError = (status, code, message) => Object.assign(new Error(message), { status, code });

let pepper = null;
const pepperKey = () => { const master = key(); if (!pepper || pepper.master !== master) pepper = { master, value: Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'docknest-api-token', 32)) }; return pepper.value; };
const fingerprint = (salt, secret) => createHmac('sha256', pepperKey()).update(salt).update(secret, 'utf8').digest();
let dummy = null;
const decoy = () => dummy ??= (() => { const salt = randomBytes(16); return { salt, hash: fingerprint(salt, randomBytes(32).toString('base64url')) }; })();

export const claimsToken = header => typeof header === 'string' && /^\s*bearer\s+dnt_/i.test(header);
export const credentialOf = header => (/^\s*bearer\s+(\S+)\s*$/i.exec(String(header ?? '')) ?? [])[1] ?? '';

export function authenticate(header, now = Date.now()) {
  const match = TOKEN.exec(credentialOf(header));
  const row = match ? db.prepare('SELECT t.*,u.disabled AS creator_disabled,u.role AS creator_role FROM api_tokens t LEFT JOIN users u ON u.id=t.created_by WHERE t.id=?').get(match[1]) : undefined;
  const { salt, hash } = row ? { salt: Buffer.from(row.salt, 'hex'), hash: Buffer.from(row.secret_hash, 'hex') } : decoy();
  const same = timingSafeEqual(fingerprint(salt, match ? match[2] : 'x'.repeat(43)), hash.length === 32 ? hash : Buffer.alloc(32));
  if (!row || !same) return { ok: false, tokenId: row ? row.id : null, reason: match ? (row ? 'wrong' : 'unknown') : 'malformed' };
  const reason = row.revoked_at ? 'revoked' : Date.parse(row.expires_at) <= now ? 'expired' : row.creator_disabled !== 0 || row.creator_role !== 'admin' ? 'creator' : null;
  if (reason) return { ok: false, tokenId: row.id, reason };
  const sites = new Set(db.prepare('SELECT site_id FROM api_token_sites WHERE token_id=?').all(row.id).map(item => item.site_id));
  return { ok: true, token: Object.freeze({ id: row.id, name: row.name, canBackup: row.can_backup === 1, canTest: row.can_test === 1, sites, lastUsedAt: row.last_used_at }) };
}

function take(key, limit, windowMs, now) {
  const previous = db.prepare('SELECT * FROM rate_limits WHERE key=?').get(key);
  if (previous && previous.reset_at > now && previous.attempts >= limit) return Math.max(1, Math.ceil((previous.reset_at - now) / 1000));
  db.prepare('INSERT INTO rate_limits VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET attempts=excluded.attempts,reset_at=excluded.reset_at').run(key, previous && previous.reset_at > now ? previous.attempts + 1 : 1, previous && previous.reset_at > now ? previous.reset_at : now + windowMs);
  return 0;
}
export const spendRequest = (token, now = Date.now()) => take('api-token:' + token.id, AUTOMATION_LIMITS.requestsPerMinute, 60_000, now);
export const spendTrigger = (token, now = Date.now()) => take('api-token-trigger:' + token.id, AUTOMATION_LIMITS.triggersPerHour, 3_600_000, now);

export function noteUse(token, now = Date.now()) {
  db.prepare('UPDATE api_tokens SET last_used_at=? WHERE id=? AND (last_used_at IS NULL OR last_used_at<?)').run(new Date(now).toISOString(), token.id, new Date(now - 60_000).toISOString());
}

const statusOf = (row, now) => row.revoked_at ? 'revoked' : Date.parse(row.expires_at) <= now ? 'expired' : Date.parse(row.expires_at) - now <= 14 * DAY_MS ? 'expiring' : 'active';
export function tokenView(row, now = Date.now()) {
  const apps = db.prepare('SELECT s.id,s.name,(SELECT 1 FROM site_archives a WHERE a.site_id=s.id) AS archived FROM api_token_sites t JOIN sites s ON s.id=t.site_id WHERE t.token_id=? ORDER BY s.name COLLATE NOCASE,s.id').all(row.id).map(app => ({ id: app.id, name: app.name, ...(app.archived ? { removed: true } : {}) }));
  const creator = db.prepare('SELECT name FROM users WHERE id=?').get(row.created_by)?.name ?? null;
  return { id: row.id, name: row.name, apps, actions: [...(row.can_backup ? ['backup'] : []), ...(row.can_test ? ['restore-test'] : [])], createdAt: row.created_at, createdBy: creator, expiresAt: row.expires_at, revokedAt: row.revoked_at, lastUsedAt: row.last_used_at, status: statusOf(row, now) };
}
export function listTokens(now = Date.now()) {
  return db.prepare('SELECT * FROM api_tokens ORDER BY (revoked_at IS NULL) DESC,expires_at DESC,id').all().map(row => tokenView(row, now));
}
const activeCount = now => db.prepare('SELECT COUNT(*) AS n FROM api_tokens WHERE revoked_at IS NULL AND expires_at>?').get(new Date(now).toISOString()).n;

export function createToken({ name, apps, actions, expiresInDays }, actor, now = Date.now()) {
  const secret = randomBytes(32).toString('base64url'), salt = randomBytes(16);
  const created = transaction(() => {
    if (activeCount(now) >= TOKEN_LIMITS.maxActive) throw httpError(409, 'TOKEN_LIMIT', `You can have up to ${TOKEN_LIMITS.maxActive} working API tokens. Revoke one you no longer use first.`);
    for (const siteId of apps) if (!db.prepare('SELECT 1 FROM sites WHERE id=? AND id NOT IN (SELECT site_id FROM site_archives)').get(siteId)) throw httpError(400, 'APP_UNKNOWN', 'One of the chosen apps no longer exists. Reload the page and choose again.');
    let tokenId;
    do tokenId = randomBytes(8).toString('hex'); while (db.prepare('SELECT 1 FROM api_tokens WHERE id=?').get(tokenId));
    const createdAt = new Date(now).toISOString(), expiresAt = new Date(now + expiresInDays * DAY_MS).toISOString();
    db.prepare('INSERT INTO api_tokens(id,name,salt,secret_hash,can_backup,can_test,created_by,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)').run(tokenId, name, salt.toString('hex'), fingerprint(salt, secret).toString('hex'), actions.includes('backup') ? 1 : 0, actions.includes('restore-test') ? 1 : 0, actor, createdAt, expiresAt);
    for (const siteId of apps) db.prepare('INSERT INTO api_token_sites(token_id,site_id) VALUES(?,?)').run(tokenId, siteId);
    audit(actor, 'api_token.created', tokenId, { tokenId, name, apps: apps.length, actions, expiresAt });
    return tokenId;
  });
  return { token: `dnt_${created}_${secret}`, item: tokenView(db.prepare('SELECT * FROM api_tokens WHERE id=?').get(created), now) };
}

const tokenRow = tokenId => db.prepare('SELECT * FROM api_tokens WHERE id=?').get(String(tokenId)) ?? (() => { throw httpError(404, 'NOT_FOUND', 'This API token no longer exists.'); })();
export function revokeToken(tokenId, actor, now = Date.now()) {
  return transaction(() => {
    const row = tokenRow(tokenId);
    if (!row.revoked_at) {
      db.prepare('UPDATE api_tokens SET revoked_at=?,revoked_by=? WHERE id=? AND revoked_at IS NULL').run(new Date(now).toISOString(), actor, row.id);
      audit(actor, 'api_token.revoked', row.id, { tokenId: row.id, name: row.name });
    }
    return tokenView(tokenRow(row.id), now);
  });
}
export function removeToken(tokenId, actor, now = Date.now()) {
  transaction(() => {
    const row = tokenRow(tokenId);
    if (!row.revoked_at && Date.parse(row.expires_at) > now) throw httpError(409, 'TOKEN_ACTIVE', 'Revoke this token before you remove it.');
    db.prepare('DELETE FROM api_tokens WHERE id=?').run(row.id);
    audit(actor, 'api_token.removed', row.id, { tokenId: row.id, name: row.name });
  });
  return { removed: true };
}
export function recordRun(token, { kind, jobId = null, testId = null, siteId }, now = Date.now()) {
  db.prepare('INSERT INTO api_token_runs(token_id,kind,job_id,test_id,site_id,created_at) VALUES(?,?,?,?,?,?)').run(token.id, kind, jobId, testId, siteId, new Date(now).toISOString());
}
export const runOf = (token, runId) => db.prepare('SELECT * FROM api_token_runs WHERE token_id=? AND (job_id=? OR test_id=?) ORDER BY id DESC LIMIT 1').get(token.id, runId, runId);
export const tokenNames = ids => ids.length ? Object.fromEntries(db.prepare(`SELECT id,name FROM api_tokens WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids).map(row => ['token:' + row.id, row.name])) : {};
