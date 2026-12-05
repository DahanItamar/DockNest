import { clientKey } from '../client-key.js';

export const progressLimit = Object.freeze({ perMinute: 120, windowMs: 60_000, clients: 10_000 });

export function createLimiter({ perMinute = progressLimit.perMinute, windowMs = progressLimit.windowMs, clients = progressLimit.clients, now = Date.now } = {}) {
  const windows = new Map();
  return key => {
    const t = now();
    if (windows.size >= clients && !windows.has(key)) { for (const [name, window] of windows) if (window.reset <= t) windows.delete(name); if (windows.size >= clients) windows.clear(); }
    let window = windows.get(key);
    if (!window || window.reset <= t) { window = { count: 0, reset: t + windowMs }; windows.set(key, window); }
    window.count += 1;
    return window.count <= perMinute ? 0 : Math.max(1, Math.ceil((window.reset - t) / 1000));
  };
}

export function progressHandler(service, limiter = createLimiter()) {
  return (req, res) => {
    res.set('Cache-Control', 'no-store');
    const wait = limiter(clientKey(req.ip));
    if (wait) { res.set('Retry-After', String(wait)); return res.status(429).json({ error: 'Too many requests. Try again in ' + wait + (wait === 1 ? ' second.' : ' seconds.'), code: 'RATE_LIMITED', retryAfter: wait }); }
    const { active, phase, to, state, stale, updatedAt, events } = service.progress();
    res.json({ active, phase, to, state, stale, updatedAt, events: events.map(({ phase: eventPhase, at }) => ({ phase: eventPhase, at })) });
  };
}

const EXEMPT_GET = new Set(['/api/version', '/api/updates/progress', '/api/updates', '/api/updates/status', '/api/auth/status']);
const ACKNOWLEDGE = /^\/api\/updates\/requests\/[0-9a-f-]{36}\/acknowledge$/;
export function lockExempt(method, path) {
  if (method === 'GET') return EXEMPT_GET.has(path);
  return method === 'POST' && (path === '/api/auth/logout' || ACKNOWLEDGE.test(path));
}
export function lockMiddleware(service) {
  return (req, res, next) => {
    if (!service.locked()) return next();
    const path = (req.originalUrl ?? req.url).split('?')[0];
    if (lockExempt(req.method, path)) return next();
    res.set('Cache-Control', 'no-store');
    res.status(423).json({ error: 'UPDATE_IN_PROGRESS' });
  };
}
