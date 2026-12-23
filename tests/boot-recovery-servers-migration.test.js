import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, migrations, compatFloor, schemaVersion } from '../src/migrations.js';

const quiet = () => {}, at = '2026-12-01T00:00:00.000Z', sha = 'a'.repeat(64);
const upTo = version => migrations.filter(migration => migration.version <= version);
const schema = db => db.prepare('SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name').all().map(row => ({ ...row }));
const rows = (db, table) => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all().map(row => ({ ...row }));
const servers = db => Object.fromEntries(db.prepare('SELECT site_id,server_id,installed_at FROM boot_recovery_servers ORDER BY site_id').all().map(row => [row.site_id, [row.server_id, row.installed_at]]));
async function withDatabase(work) {
  const directory = await mkdtemp(join(tmpdir(), 'docknest-boot-servers-')); let db;
  try {
    const file = join(directory, 'state.sqlite'); db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000;');
    migrate(db, { file, list: upTo(37), log: quiet });
    db.exec(['old', 'new'].map(name => `INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES('${name}','${name}','${name}.example.invalid',22,'root','k','f','${at}');`).join(''));
    await work(db, file);
  } finally { db?.close(); await rm(directory, { recursive: true, force: true }); }
}
function history(db) {
  let count = 0;
  const audit = (site, action, detail = {}) => db.prepare('INSERT INTO audit_events VALUES(?,?,?,?,?,?)').run('event-' + ++count, 'worker', action, site, typeof detail === 'string' ? detail : JSON.stringify(detail), at);
  const install = (site, detail = { bundleSha256: sha }) => {
    db.prepare('INSERT INTO boot_recovery_installs VALUES(?,?,?,?) ON CONFLICT(site_id) DO UPDATE SET bundle_sha256=excluded.bundle_sha256').run(site, sha, 3, `installed-${site}`);
    audit(site, 'boot_recovery.installed', detail);
  };
  const complete = (site, from, to) => audit(site, 'move.complete', { move: 'm', from, to });
  const switchBack = (site, from, to) => audit(site, 'move.switch_back', { move: 'm', from, to });
  const site = (name, server) => db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(name, server, name, '{}', at);
  return { audit, install, complete, switchBack, site };
}

test('migration 38 is one compatible line and the floor stays 1', async () => {
  const lines = (await readFile(new URL('../src/migrations.js', import.meta.url), 'utf8')).split(/\r?\n/).filter(line => line.includes("name: 'boot-recovery-servers'"));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^ {2}\{ version: 38, name: 'boot-recovery-servers', compatible: true, up: bootRecoveryServers \},$/);
  assert.equal(compatFloor(migrations), 1);
});

test('a v37 database gives every boot recovery install the server it was made on, and none when the history does not prove it', () => withDatabase((db, file) => {
  const { audit, install, complete, switchBack, site } = history(db);
  site('never-moved', 'old'); install('never-moved'); audit('never-moved', 'backup.queued');
  site('edited-before', 'old'); audit('edited-before', 'site.update'); install('edited-before');
  site('urls-changed', 'old'); install('urls-changed'); audit('urls-changed', 'site.update', { probeTargetsChanged: ['healthUrl'], duringRecovery: true });
  site('moved', 'new'); install('moved'); complete('moved', 'old', 'new');
  site('reinstalled', 'new'); install('reinstalled'); complete('reinstalled', 'old', 'new'); install('reinstalled');
  site('switched-back', 'old'); install('switched-back'); complete('switched-back', 'old', 'new'); switchBack('switched-back', 'new', 'old');
  site('legacy', 'old'); audit('legacy', 'boot_recovery.installed');
  site('legacy-moved', 'new'); audit('legacy-moved', 'boot_recovery.installed'); complete('legacy-moved', 'old', 'new');
  site('edited-after', 'old'); install('edited-after'); audit('edited-after', 'site.update');
  site('gap', 'old'); install('gap'); complete('gap', 'old', 'new');
  site('no-servers', 'new'); install('no-servers'); audit('no-servers', 'move.complete');
  site('unreadable', 'new'); install('unreadable'); audit('unreadable', 'move.complete', 'null');
  site('gone-server', 'new'); install('gone-server'); complete('gone-server', 'deleted', 'new');
  site('no-record', 'old'); db.prepare('INSERT INTO boot_recovery_installs VALUES(?,?,?,?)').run('no-record', sha, 3, at);
  site('other-record', 'old'); install('other-record', { bundleSha256: 'b'.repeat(64) });
  site('never-installed', 'old');
  audit('deleted-site', 'boot_recovery.installed');
  const before = schema(db), installs = rows(db, 'boot_recovery_installs'), events = rows(db, 'audit_events');
  const result = migrate(db, { file, log: quiet });
  assert.deepEqual([result.from, result.to], [37, schemaVersion]);
  assert.deepEqual(servers(db), {
    'edited-before': ['old', 'installed-edited-before'], legacy: ['old', at], 'legacy-moved': ['old', at], moved: ['old', 'installed-moved'], 'never-moved': ['old', 'installed-never-moved'],
    reinstalled: ['new', 'installed-reinstalled'], 'switched-back': ['old', 'installed-switched-back'], 'urls-changed': ['old', 'installed-urls-changed']
  });
  assert.deepEqual(rows(db, 'boot_recovery_installs'), installs); assert.deepEqual(rows(db, 'audit_events'), events);
  for (const row of before) assert.deepEqual(schema(db).find(item => item.name === row.name), row, `${row.name} keeps its definition`);
  db.prepare("DELETE FROM boot_recovery_servers WHERE site_id='moved'").run();
  migrations.find(migration => migration.version === 38).up(db);
  assert.equal(servers(db).moved, undefined, 'a second run does not backfill again');
}));

test('a release on schema 37 still starts and records installs on a newer database', () => withDatabase((db, file) => {
  const { install, site } = history(db);
  site('app', 'old');
  migrate(db, { file, log: quiet });
  assert.deepEqual(migrate(db, { file, list: upTo(37), log: quiet }), { from: schemaVersion, to: schemaVersion, snapshot: null });
  install('app');
  assert.equal(rows(db, 'boot_recovery_installs').length, 1);
  assert.deepEqual(servers(db), {}, 'the server is unknown, so the install is not trusted after the next upgrade');
}));
