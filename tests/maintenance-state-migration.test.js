import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, migrations, compatFloor, schemaVersion } from '../src/migrations.js';

const quiet = () => {}, day = number => `2026-12-${String(number).padStart(2, '0')}T00:00:00.000Z`;
const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const released = (() => { try { return execFileSync('git', ['show', 'v3.0.11:src/migrations.js'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 }); } catch { return null; } })();
const schema = db => db.prepare('SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name').all().map(row => ({ ...row }));
const states = db => db.prepare('SELECT site_id,owner_hold,until_answered,adopt_from IS NOT NULL AS adopts,request,requested_by,ready,is_on,checked_at FROM maintenance_state ORDER BY site_id').all().map(row => ({ ...row }));
async function withOlder(list, migrateOld, work) {
  const directory = await mkdtemp(join(tmpdir(), 'docknest-maintenance-state-')); let db;
  try {
    const file = join(directory, 'state.sqlite'); db = new DatabaseSync(file);
    db.exec('PRAGMA foreign_keys=ON'); migrateOld(db, { file, ...(list ? { list } : {}), log: quiet });
    db.exec(`INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES('server','Server','s.example.invalid',22,'root','k','f','${day(1)}')`);
    for (const site of ['on', 'off', 'never', 'removed', 'damaged']) db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(site, 'server', site, '{}', day(1));
    db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run('static', 'server', 'static', '{"kind":"static"}', day(1)); db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run('unreadable', 'server', 'unreadable', 'not json', day(1));
    db.prepare('INSERT INTO site_archives(site_id,archived_at) VALUES(?,?)').run('removed', day(2));
    const event = (target, detail, at) => db.prepare('INSERT INTO audit_events VALUES(?,?,?,?,?,?)').run(`${target}-${at}`, 'administrator', 'maintenance.set', target, detail, at);
    event('on', '{"enabled":false}', day(3)); event('on', '{"enabled":true}', day(4)); event('off', '{"enabled":true}', day(3)); event('off', '{"enabled":false}', day(4));
    event('removed', '{"enabled":true}', day(4)); event('static', '{"enabled":true}', day(4)); event('unreadable', '{"enabled":true}', day(4)); event('damaged', 'not json', day(4)); event('gone', '{"enabled":true}', day(4)); event(null, '{"enabled":true}', day(5));
    await work(db, file);
  } finally { db?.close(); await rm(directory, { recursive: true, force: true }); }
}
const upgraded = (db, file) => {
  const before = schema(db); migrate(db, { file, log: quiet });
  for (const row of before) assert.deepEqual(schema(db).find(item => item.name === row.name), row, row.name + ' keeps its definition');
  assert.deepEqual(states(db), ['on', 'unreadable'].map(site_id => ({ site_id, owner_hold: 1, until_answered: 1, adopts: 1, request: 'check', requested_by: 'upgrade', ready: null, is_on: null, checked_at: null })), 'only an app whose last request was On is marked, and its real state is still to be checked');
};

test('migration 40 is compatible and marks only the apps a person left on, never a static one', () => withOlder(migrations.filter(item => item.version <= 39), migrate, (db, file) => {
  assert.deepEqual([migrations[39].version, migrations[39].name, migrations[39].compatible], [40, 'maintenance-state', true]); assert.equal(compatFloor(migrations), 1);
  upgraded(db, file);
  const after = schema(db); migrations[39].up(db); assert.deepEqual(schema(db), after);
  assert.deepEqual(migrate(db, { file, log: quiet }), { from: schemaVersion, to: schemaVersion, snapshot: null });
  assert.throws(() => db.exec("UPDATE maintenance_state SET holder='someone'"), /CHECK/); assert.throws(() => db.exec("UPDATE maintenance_state SET request='delete'"), /CHECK/);
}));

test('a database made by 3.0.11 upgrades, and 3.0.11 still starts on it afterwards', { skip: !released && 'the 3.0.11 tag is not in this history' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'docknest-released-'));
  try {
    const file = join(directory, 'migrations-3.0.11.mjs'); await writeFile(file, released); const old = await import(pathToFileURL(file).href);
    await withOlder(null, old.migrate, (db, database) => {
      upgraded(db, database); const messages = [];
      assert.deepEqual(old.migrate(db, { file: database, log: message => messages.push(message) }), { from: schemaVersion, to: schemaVersion, snapshot: null }); assert.match(messages.join('\n'), /only adds compatible objects/);
      db.exec("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES('step','on','maintenance','maintenance_queued','queued','2026-12-20','{}')");
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running','recovery_required')").get().n, 0, 'a step left behind blocks nothing in 3.0.11');
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
