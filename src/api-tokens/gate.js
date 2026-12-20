import { audit } from '../db.js';
import { clientKey } from '../client-key.js';
import { createLimiter } from '../updates/lock.js';
import { hideApiTokens } from '../../shared/api-token-pattern.js';
import { authenticate, claimsToken, spendRequest } from './tokens.js';

export const AUTOMATION_PATH = /^\/api\/automation(?:\/|$)/i;
export const GATE_LIMITS = Object.freeze({ failuresPerIp: 20, failureWindowMs: 15 * 60_000, deniedAuditsPerToken: 30, deniedAuditsFailed: 200, deniedAuditsAnonymous: 200, auditWindowMs: 3_600_000 });
const INVALID = { error: 'The API token is missing, wrong, expired or revoked. Send it in the header Authorization: Bearer <token>.', code: 'TOKEN_INVALID' };
const MIXED = { error: 'API tokens work only from scripts. Send the request without a browser sign-in cookie or Origin header.', code: 'TOKEN_INVALID' };
const SCOPE = { error: 'This API token cannot do that. It can only start a backup or a restore test of its own apps and read those runs.', code: 'TOKEN_SCOPE' };
const SLOW_DOWN = { error: 'This API token sent too many requests. Try again later.', code: 'RATE_LIMITED' };
const TOO_MANY = { error: 'Too many failed API token attempts from this address. Try again later.', code: 'TOKEN_RATE_LIMITED' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const segment = part => UUID.test(part) || part.length < 20 ? part : '[hidden]';
export const routeOf = req => `${String(req.method).slice(0, 10)} ${hideApiTokens(String(req.originalUrl ?? req.url ?? '').split('?')[0]).replace(/[\u0000-\u001f\u007f]/g, '').split('/').map(segment).join('/').slice(0, 120)}`;
const hasSessionCookie = req => /(?:^|;)\s*dbm_session=/.test(String(req.headers.cookie ?? ''));

export function createTokenGuards() {
  return {
    failures: createLimiter({ perMinute: GATE_LIMITS.failuresPerIp, windowMs: GATE_LIMITS.failureWindowMs }),
    tokenAudits: createLimiter({ perMinute: GATE_LIMITS.deniedAuditsPerToken, windowMs: GATE_LIMITS.auditWindowMs }),
    failedAudits: createLimiter({ perMinute: GATE_LIMITS.deniedAuditsFailed, windowMs: GATE_LIMITS.auditWindowMs, clients: 1 }),
    anonymousAudits: createLimiter({ perMinute: GATE_LIMITS.deniedAuditsAnonymous, windowMs: GATE_LIMITS.auditWindowMs, clients: 1 }),
  };
}
export function auditDenied(guards, req, { tokenId = null, name = null, siteId = null, status, reason }) {
  const allowed = !(status !== 401 && tokenId ? guards.tokenAudits(tokenId) : tokenId ? guards.failedAudits('all') : guards.anonymousAudits('all'));
  if (allowed) audit(tokenId ? 'token:' + tokenId : 'anonymous', 'api_token.denied', tokenId, { tokenId, ...(name ? { name } : {}), route: routeOf(req), ...(siteId ? { siteId } : {}), status, reason });
}

export function apiTokenGate(guards = createTokenGuards()) {
  return (req, res, next) => {
    const automation = AUTOMATION_PATH.test(req.originalUrl.split('?')[0]), claimed = claimsToken(req.headers.authorization);
    if (!automation && !claimed) return next();
    res.set('Cache-Control', 'no-store');
    if (hasSessionCookie(req) || req.headers.origin !== undefined) return res.status(401).json(MIXED);
    const result = authenticate(req.headers.authorization);
    if (!result.ok) {
      const wait = guards.failures(clientKey(req.ip));
      if (wait) { res.set('Retry-After', String(wait)); return res.status(429).json(TOO_MANY); }
      auditDenied(guards, req, { tokenId: result.tokenId, status: 401, reason: result.reason });
      return res.status(401).json(INVALID);
    }
    if (!automation) {
      const wait = spendRequest(result.token);
      if (wait) { res.set('Retry-After', String(wait)); return res.status(429).json(SLOW_DOWN); }
      auditDenied(guards, req, { tokenId: result.token.id, name: result.token.name, status: 403, reason: 'route' });
      return res.status(403).json(SCOPE);
    }
    req.apiToken = result.token;
    next();
  };
}
export const DENIAL = Object.freeze({ INVALID, SCOPE });
