import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { isWorker, healthUrl } from '../src/healthcheck.js';

test('the worker container is recognised from its start command, the API is not', () => {
  assert.equal(isWorker('/sbin/docker-init\0--\0node\0src/worker.js\0'), true);
  assert.equal(isWorker('node\0/app/src/worker.js\0'), true);
  assert.equal(isWorker('npm\0run\0worker\0'), true);
  assert.equal(isWorker('/sbin/docker-init\0--\0node\0src/server.js\0'), false);
  assert.equal(isWorker('node\0src/worker-status.js\0'), false);
  assert.equal(isWorker(''), false);
});

test('the API is checked on its own port and bind address', () => {
  assert.equal(healthUrl({}), 'http://127.0.0.1:3000/healthz');
  assert.equal(healthUrl({ PORT: '8080', HOST: '0.0.0.0' }), 'http://127.0.0.1:8080/healthz');
  assert.equal(healthUrl({ HOST: '::' }), 'http://127.0.0.1:3000/healthz');
  assert.equal(healthUrl({ HOST: '10.0.0.5' }), 'http://10.0.0.5:3000/healthz');
  assert.equal(healthUrl({ HOST: 'fd00::5' }), 'http://[fd00::5]:3000/healthz');
});

test('the image declares the healthcheck with a start grace period', () => {
  const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
  assert.match(dockerfile, /^HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 CMD \["node", "src\/healthcheck\.js"\]$/m);
});

test('the script exits 0 for a healthy API and 1 when nothing answers', { skip: process.platform !== 'linux' && 'reads /proc/1/cmdline' }, async () => {
  const server = createServer((req, res) => { res.statusCode = req.url === '/healthz' ? 200 : 404; res.end('{}'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const script = new URL('../src/healthcheck.js', import.meta.url).pathname;
  const run = port => new Promise(resolve => spawn(process.execPath, [script], { env: { ...process.env, PORT: String(port), HOST: '' }, stdio: 'ignore' }).on('exit', resolve));
  const { port } = server.address();
  try {
    assert.equal(await run(port), 0);
  } finally { await new Promise(resolve => server.close(resolve)); }
  assert.equal(await run(port), 1);
});
