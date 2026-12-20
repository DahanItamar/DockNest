import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const lines = source.split(/\r?\n/);
const LIMITER = "app.use('/api', requireAuth, csrf, rateLimit('api',";
const BEFORE_LIMITER = [
  "app.use('/api', (req, res, next) => {",
  "app.get('/api/version',",
  "app.get('/api/updates/progress',",
  "app.use('/api', lockMiddleware(updates));",
  "app.use('/api', apiTokenGate(tokenGuards));",
  "app.use('/api/automation', automationRoutes(tokenGuards));",
  "app.use('/api', session);",
  "app.use('/api/auth', auth);",
];

test('every /api route is mounted after the global auth, CSRF and rate limit, except a fixed list', () => {
  const limiter = lines.findIndex(line => line.startsWith(LIMITER));
  assert.ok(limiter > 0, 'global /api rate limiter is mounted');
  const early = lines.slice(0, limiter).filter(line => /^app\.(use|get|post|put|patch|delete|all)\(\s*['"]\/api/.test(line));
  for (const line of early) assert.ok(BEFORE_LIMITER.some(allowed => line.startsWith(allowed)), `mounted before the rate limiter: ${line.slice(0, 80)}`);
});

test('every public auth POST has its own rate limit, and the rest need a session', () => {
  const auth = readFileSync(new URL('../src/auth.js', import.meta.url), 'utf8');
  const posts = auth.split(/\r?\n/).filter(line => /^auth\.post\(/.test(line));
  assert.ok(posts.length > 0);
  for (const line of posts) assert.match(line, /rateLimit\(|requireAuth,csrf/, line.slice(0, 60));
});
