import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-domain-facts-'));
Object.assign(process.env, {
  DATA_DIR: directory,
  BACKUP_DIR: join(directory, 'backups'),
  BACKUP_STORAGE: 'local',
  MASTER_KEY_FILE: join(directory, 'master.key'),
  SETUP_TOKEN_FILE: join(directory, 'setup.token'),
  SECURE_COOKIES: 'false',
  NODE_ENV: 'test',
  APP_ORIGIN: 'http://127.0.0.1:3000',
});
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });

const { ROUTING_FORMAT, domainName, normalizeRouting, storeRouting, routingOf } = await import('../src/domains/facts.js');

const FIXED_AT = Date.parse('2026-11-19T12:00:00.000Z');

test('normalizeRouting returns null for a missing report or a wrong format', () => {
  for (const input of [undefined, null, 'routing', 42, [], {}, { format: 0 }, { format: 2 }, { format: '1' }]) {
    assert.equal(normalizeRouting(input, [], FIXED_AT), null);
  }
});

test('domainName normalizes case and trailing dot and rejects wildcards and over-long names', () => {
  assert.equal(domainName('SHOP.EXAMPLE.INVALID.'), 'shop.example.invalid');
  assert.equal(domainName('Api.Sub.Example.Invalid'), 'api.sub.example.invalid');
  assert.equal(domainName('*.example.invalid'), null);
  assert.equal(domainName('*.SHOP.EXAMPLE.INVALID.'), null);
  assert.equal(domainName(''), null);
  assert.equal(domainName(null), null);
  assert.equal(domainName('not a domain'), null);

  const label50 = 'a'.repeat(50);
  const exact253 = `${label50}.${label50}.${label50}.${label50}.${'b'.repeat(33)}.example.invalid`;
  assert.equal(exact253.length, 253);
  assert.equal(domainName(exact253), exact253);

  const over253 = `${label50}.${label50}.${label50}.${label50}.${'b'.repeat(34)}.example.invalid`;
  assert.equal(over253.length, 254);
  assert.equal(domainName(over253), null);
});

test('normalizeRouting drops routes with an unknown proxy or no valid domain', () => {
  const result = normalizeRouting(
    {
      format: ROUTING_FORMAT,
      routes: [
        null,
        { proxy: 'apache', domains: ['bad-proxy.example.invalid'] },
        { proxy: 'nginx', domains: [] },
        { proxy: 'nginx', domains: ['*.example.invalid', 'bad domain'] },
        { proxy: 'nginx', domains: ['ok-nginx.example.invalid'] },
        { proxy: 'npm', domains: ['ok-npm.example.invalid'] },
        { proxy: 'caddy', domains: ['ok-caddy.example.invalid'] },
        { proxy: 'traefik', domains: ['ok-traefik.example.invalid'] },
      ],
    },
    [],
    FIXED_AT,
  );

  assert.equal(result.format, ROUTING_FORMAT);
  assert.equal(result.at, '2026-11-19T12:00:00.000Z');
  assert.deepEqual(
    result.routes.map(r => [r.proxy, r.domains]),
    [
      ['nginx', ['ok-nginx.example.invalid']],
      ['npm', ['ok-npm.example.invalid']],
      ['caddy', ['ok-caddy.example.invalid']],
      ['traefik', ['ok-traefik.example.invalid']],
    ],
  );
});

test('normalizeRouting filters ports, deduplicates values, and validates docRoot only on static routes', () => {
  const result = normalizeRouting(
    {
      format: ROUTING_FORMAT,
      routes: [
        {
          proxy: 'nginx',
          container: 'web_1',
          domains: ['SHOP.EXAMPLE.INVALID.', 'shop.example.invalid', '*.example.invalid'],
          upstreams: [
            'http://192.0.2.10:8080',
            'http://192.0.2.10:8080',
            'https://[2001:db8::1]:443',
            'http://192.0.2.10:65536',
            'http://user:pass@192.0.2.10:8080',
            'not-a-url',
          ],
          containers: ['web_1', 'web_1', 'invalid container!'],
          static: true,
          root: '/var/www/site',
          understood: false,
          listen: [0, 65536, -1, '80', 80.5, 80, 443, 80, 65535, 1],
          certificates: ['shop.example.invalid', 'shop.example.invalid', 'bad cert!'],
        },
        {
          proxy: 'caddy',
          container: 'bad container!',
          domains: ['static-traversal.example.invalid'],
          static: true,
          root: '/var/www/../etc/passwd',
          listen: [443],
        },
        {
          proxy: 'nginx',
          domains: ['non-static-root.example.invalid'],
          static: false,
          root: '/var/www/ignored',
        },
      ],
      containers: [
        { name: 'web_1', running: true, health: 'healthy', published: [0, 65536, '8080', 8080, 8080, 8443] },
        { name: 'worker_1', running: 'yes', health: 'unknown', published: [9000] },
        { name: 'bad name!', running: true },
      ],
    },
    [],
    FIXED_AT,
  );

  assert.equal(result.routes.length, 3);
  assert.deepEqual(result.routes[0], {
    proxy: 'nginx',
    container: 'web_1',
    domains: ['shop.example.invalid'],
    upstreams: ['http://192.0.2.10:8080', 'https://[2001:db8::1]:443'],
    containers: ['web_1'],
    static: true,
    root: '/var/www/site',
    understood: false,
    listen: [80, 443, 65535, 1],
    certificates: ['shop.example.invalid'],
  });

  assert.equal('container' in result.routes[1], false);
  assert.equal('root' in result.routes[1], false);
  assert.equal(result.routes[1].understood, true);

  assert.equal(result.routes[2].static, false);
  assert.equal('root' in result.routes[2], false);

  assert.deepEqual(result.containers, [
    { name: 'web_1', running: true, health: 'healthy', published: [8080, 8443] },
    { name: 'worker_1', running: false, health: null, published: [9000] },
  ]);
});

test('normalizeRouting sets incomplete to true unless the report explicitly says false', () => {
  assert.equal(normalizeRouting({ format: ROUTING_FORMAT }, [], FIXED_AT).incomplete, true);
  assert.equal(normalizeRouting({ format: ROUTING_FORMAT, incomplete: null }, [], FIXED_AT).incomplete, true);
  assert.equal(normalizeRouting({ format: ROUTING_FORMAT, incomplete: 'false' }, [], FIXED_AT).incomplete, true);
  assert.equal(normalizeRouting({ format: ROUTING_FORMAT, incomplete: true }, [], FIXED_AT).incomplete, true);
  assert.equal(normalizeRouting({ format: ROUTING_FORMAT, incomplete: false }, [], FIXED_AT).incomplete, false);
});

test('normalizeRouting sanitizes addresses, port80, proxies, notUnderstood, and certificates', () => {
  const futureEpoch = Math.floor(FIXED_AT / 1000) + 30 * 86400;
  const pastEpoch = Math.floor(FIXED_AT / 1000) - 3600;
  const result = normalizeRouting(
    {
      format: ROUTING_FORMAT,
      incomplete: false,
      port80: 'yes',
      addresses: ['192.0.2.10', '192.0.2.10', '2001:db8::1', 'not-an-ip', 12345],
      proxies: [
        { proxy: 'nginx', container: 'edge-proxy', running: true },
        { proxy: 'caddy', container: 'bad name!', running: 'yes' },
        { proxy: 'apache', container: 'httpd', running: true },
      ],
      notUnderstood: [
        { proxy: 'traefik', container: 'app-1', router: 'web_router-1' },
        { proxy: 'traefik', container: 'app-1', router: 'bad router!' },
        { proxy: 'apache', container: 'app-1', router: 'valid_router' },
      ],
    },
    [
      {
        source: 'certbot',
        name: 'shop.example.invalid',
        domains: ['shop.example.invalid'],
        notAfter: futureEpoch,
        renewal: 'failed',
        renewalAt: pastEpoch,
        renewalCategory: 'connection-refused',
      },
      {
        source: 'certbot',
        name: 'ok.example.invalid',
        domains: ['ok.example.invalid'],
        notAfter: futureEpoch,
        renewal: 'ok',
        renewalCategory: 'timeout',
      },
      {
        source: 'unknown',
        name: 'ignored.example.invalid',
        notAfter: futureEpoch,
      },
    ],
    FIXED_AT,
  );

  assert.equal(result.port80, null);
  assert.deepEqual(result.addresses, ['192.0.2.10', '2001:db8::1']);
  assert.deepEqual(result.proxies, [
    { proxy: 'nginx', container: 'edge-proxy', running: true },
    { proxy: 'caddy', container: null, running: false },
  ]);
  assert.deepEqual(result.notUnderstood, [{ proxy: 'traefik', container: 'app-1', router: 'web_router-1' }]);
  assert.deepEqual(result.certificates, [
    {
      source: 'certbot',
      name: 'shop.example.invalid',
      notAfter: new Date(futureEpoch * 1000).toISOString(),
      expired: false,
      domains: ['shop.example.invalid'],
      renewal: 'failed',
      renewalCategory: 'connection-refused',
    },
    {
      source: 'certbot',
      name: 'ok.example.invalid',
      notAfter: new Date(futureEpoch * 1000).toISOString(),
      expired: false,
      domains: ['ok.example.invalid'],
      renewal: 'ok',
    },
  ]);
});

test('storeRouting and routingOf round-trip facts and mark oversized reports incomplete', () => {
  assert.equal(routingOf('missing-server'), null);

  const small = normalizeRouting(
    {
      format: ROUTING_FORMAT,
      incomplete: false,
      port80: true,
      addresses: ['198.51.100.5'],
      routes: [{ proxy: 'nginx', domains: ['shop.example.invalid'], listen: [443] }],
      containers: [{ name: 'shop-web', running: true, health: 'healthy', published: [8080] }],
    },
    [],
    FIXED_AT,
  );

  storeRouting('server-small', small);
  assert.deepEqual(routingOf('server-small'), small);

  const manyRoutes = Array.from({ length: 200 }, (_, i) => ({
    proxy: 'nginx',
    container: `app-${i}`,
    domains: Array.from({ length: 40 }, (__, j) => `sub-${i}-${j}.${'x'.repeat(50)}.example.invalid`),
    upstreams: [`http://203.0.113.10:${8000 + i}`],
    containers: [`app-${i}`],
    listen: [80, 443],
  }));
  const manyContainers = Array.from({ length: 120 }, (_, i) => ({
    name: `app-${i}-${'c'.repeat(80)}`,
    running: true,
    health: 'healthy',
    published: [8080],
  }));

  const oversized = normalizeRouting(
    {
      format: ROUTING_FORMAT,
      incomplete: false,
      routes: manyRoutes,
      containers: manyContainers,
    },
    [],
    FIXED_AT,
  );
  assert.ok(JSON.stringify(oversized).length > 256 * 1024);

  storeRouting('server-large', oversized);
  const stored = routingOf('server-large');
  assert.equal(stored.incomplete, true);
  assert.equal(stored.routes.length, 50);
  assert.equal(stored.containers.length, 50);
});
