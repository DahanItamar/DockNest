import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

export async function maintenanceFixture() {
  const directory = await mkdtemp(join(tmpdir(), 'docknest-maintenance-'));
  Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:19999' });
  await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
  await mkdir(process.env.BACKUP_DIR, { recursive: true });
  const { app } = await import('../src/server.js');
  const { db } = await import('../src/db.js');
  process.once('exit', () => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  const { digest } = await import('../src/crypto.js');
  const engine = await import('../src/engine.js');
  const state = await import('../src/maintenance/state.js');
  const control = await import('../src/maintenance/control.js');
  const checks = await import('../src/maintenance/checks.js');
  const clock = { ms: Date.parse('2026-12-20T10:00:00.000Z'), serverOffset: 0 };
  state.maintenanceClock.now = () => clock.ms;
  control.maintenanceRunner.active = checks.maintenanceChecks.active = () => true;
  const hosts = new Map(), calls = [], at = () => new Date(clock.ms).toISOString(), serverNow = () => clock.ms + clock.serverOffset;
  const hooks = { before: async () => {}, after: async () => {} };

  function addServer(name = 'Server') {
    const serverId = randomUUID();
    db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, name, '192.0.2.10', 22, 'root', 'fixture', '0'.repeat(64), at());
    return serverId;
  }
  function addApp({ serverId = addServer(), name = 'Shop', kind = 'docker', checked = true, ...host } = {}) {
    const siteId = randomUUID();
    db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, name, JSON.stringify({ kind, containers: ['shop-web-1'], composeFiles: ['/opt/shop/compose.yaml'], stagingRoot: '/var/lib/docknest', domains: ['shop.example.invalid'], maintenance: { required: true, directory: '/var/lib/docknest/maintenance/' + siteId.slice(0, 8), healthUrl: '', publicUrl: 'https://shop.example.invalid/' }, healthUrl: 'https://shop.example.invalid/health' }), at());
    hosts.set(siteId, { ready: true, flag: null, since: null, page: null, healthy: true, publicOk: true, down: false, code: null, ...host });
    if (checked && kind !== 'static') state.recordState(siteId, answer(siteId));
    return { siteId, serverId, host: hosts.get(siteId) };
  }
  const answer = (siteId, code = null) => { const host = hosts.get(siteId); return { ready: host.ready, on: Boolean(host.flag), holder: host.flag, onForSeconds: host.flag ? Math.max(0, Math.floor((serverNow() - host.since) / 1000)) : null, pageSha256: host.page, code }; };
  const unreachable = () => Object.assign(new Error('connect ETIMEDOUT 192.0.2.10:22'), { code: 'ETIMEDOUT' });
  function maintenance(request) {
    const siteId = request.siteKey, host = hosts.get(siteId);
    if (host.down) throw unreachable();
    if (host.locked) return answer(siteId, 'busy');
    if (host.code) return answer(siteId, host.code);
    if (request.enabled) {
      if (!host.ready) return answer(siteId, 'not_set_up');
      if (request.page) host.page = request.pageSha256;
      if (host.flag !== 'manual') { host.flag = 'manual'; host.since = serverNow(); }
      return answer(siteId);
    }
    if (request.dueSeconds !== undefined) {
      if (host.flag !== 'manual') return answer(siteId, 'not_manual');
      if (!request.ignoreAge && (serverNow() - host.since) / 1000 < request.dueSeconds - 1) return answer(siteId, 'not_due');
    }
    if (host.flag && !host.healthy && !request.openAnyway) return { ...answer(siteId, 'unhealthy'), ...(host.stopped ? { stopped: host.stopped } : {}) };
    host.flag = null; host.since = null;
    return answer(siteId);
  }
  function sync(request) {
    if (request.apps.some(app => hosts.get(app.id).down)) throw unreachable();
    return { apps: request.apps.map(app => {
      const host = hosts.get(app.id);
      if (host.locked) return { id: app.id, published: false, code: 'busy' };
      if (app.ownerHold && host.flag === 'job' && serverNow() - host.since >= Math.max(120, app.holdSeconds ?? 0) * 1000) host.flag = 'manual';
      if (!app.page) return { id: app.id, published: false, ...answer(app.id) };
      if (!host.ready) return { id: app.id, published: false, ...answer(app.id, 'not_set_up') };
      if (host.code) return { id: app.id, published: false, ...answer(app.id, host.code) };
      const same = host.page === app.page; host.page = createHash('sha256').update(Buffer.from(request.pages[app.page], 'base64')).digest('hex');
      return { id: app.id, published: !same, ...answer(app.id) };
    }) };
  }
  engine.transport.remote = async (server, request) => {
    calls.push({ serverId: server.id, ...request });
    await hooks.before(server, request);
    if (request.operation === 'maintenance' || request.operation === 'maintenance-sync') { const result = (request.operation === 'maintenance' ? maintenance : sync)(request); await hooks.after(server, request); return result; }
    if (request.operation === 'deploy-maintenance') return {};
    throw new Error('unexpected ' + request.operation);
  };
  const settle = async () => {
    for (let round = 0; round < 20; round++) {
      control.queueDueEnds(); control.runMaintenanceJobs(); checks.tickChecks();
      const running = [...control.maintenanceRunner.running.values(), checks.maintenanceChecks.running].filter(Boolean);
      if (!running.length) return;
      await Promise.all(running);
    }
    throw new Error('maintenance work never settles');
  };
  const jobs = siteId => db.prepare("SELECT * FROM jobs WHERE site_id=? AND type='maintenance' ORDER BY created_at,rowid").all(siteId).map(row => ({ ...row, details: JSON.parse(row.details) }));
  const addJob = (siteId, status, { type = 'backup', details = {} } = {}) => { const jobId = randomUUID(); db.prepare('INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,?,?,?,?,?)').run(jobId, siteId, type, status, status, at(), JSON.stringify(details)); return jobId; };
  const fill = (table, given) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().filter(column => column.name in given || column.notnull && column.dflt_value === null).map(column => column.name);
    db.prepare(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`).run(...columns.map(name => given[name] ?? (/_at$/.test(name) ? at() : '{}')));
  };
  const addMove = ({ siteId, serverId }, moveState = 'copying') => { const moveId = randomUUID(); fill('site_moves', { id: moveId, site_id: siteId, source_server_id: serverId, target_server_id: addServer('Target'), state: moveState }); return moveId; };
  const addEdit = ({ siteId, serverId }, editState = 'queued') => { const editId = randomUUID(); fill('site_edits', { id: editId, site_id: siteId, server_id: serverId, state: editState }); return editId; };
  const audits = (action, target) => db.prepare('SELECT * FROM audit_events WHERE action=? AND target IS ? ORDER BY created_at,rowid').all(action, target).map(row => ({ actor: row.actor, detail: JSON.parse(row.detail || '{}') }));
  const wait = minutes => { clock.ms += minutes * 60_000; };
  function user(role) {
    const userId = randomUUID(), token = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId, userId + '@example.invalid', 'fixture', 'fixture', '[]', new Date().toISOString(), role, role);
    db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), userId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
    return { userId, headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf', 'Content-Type': 'application/json' } };
  }
  return { app, db, engine, state, control, checks, clock, hosts, calls, hooks, addServer, addApp, settle, jobs, addJob, addMove, addEdit, audits, wait, user, at };
}
