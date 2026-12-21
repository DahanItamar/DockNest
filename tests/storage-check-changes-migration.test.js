import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, backup } from 'node:sqlite';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, migrations, compatFloor, schemaVersion } from '../src/migrations.js';

const quiet = () => {}, ours = migrations.find(migration => migration.name === 'storage-check-changes');
const upTo = version => migrations.filter(migration => migration.version <= version);
const schema = db => db.prepare('SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name').all().map(row => ({ ...row }));
const triggers = ['backups_delete', 'backups_insert', 'backups_update', 'copies_delete', 'copies_insert', 'copies_update', 'items_delete', 'items_update', 'main_removed_delete', 'main_removed_insert', 'main_removed_update', 'runs_delete', 'runs_insert', 'runs_update'].map(name => 'storage_check_changes_' + name);
const at = '2026-12-01T00:00:00.000Z';
async function withDatabase(work) {
  const directory = await mkdtemp(join(tmpdir(), 'docknest-storage-check-changes-')); let db;
  try {
    const file = join(directory, 'state.sqlite'); db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000;');
    await work(db, file, directory);
  } finally { db?.close(); await rm(directory, { recursive: true, force: true }); }
}
const counter = db => db.prepare('SELECT n FROM storage_check_changes WHERE id=1').get().n;
function seed(db) {
  db.exec(`INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES('s','Server','server.example.invalid',22,'root','k','f','${at}');
    INSERT INTO sites VALUES('site','s','app','{}','${at}');
    INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES('j1','site','backup','completed','completed','${at}'),('j2','site','backup','completed','completed','${at}')`);
}
const addBackup = (db, id, job) => db.prepare("INSERT INTO backups VALUES(?,'site',?,?,?,10,?,'{}',0,1,?)").run(id, job, at, '/fixture/' + id, 'a'.repeat(64), at);

test('migration 35 is one compatible line and the compatibility floor stays 1', async () => {
  const lines = (await readFile(new URL('../src/migrations.js', import.meta.url), 'utf8')).split(/\r?\n/).filter(line => line.includes("name: 'storage-check-changes'"));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^ {2}\{ version: 35, name: 'storage-check-changes', compatible: true, up: db => db\.exec\(storageCheckChangesSchema\) \},$/);
  assert.equal(ours.version, 35); assert.equal(compatFloor(migrations), 1);
});

test('a v34 database gains only the change counter and its triggers, keeps every row, and an older release still opens it', () => withDatabase((db, file) => {
  migrate(db, { file, list: upTo(34), log: quiet });
  seed(db); addBackup(db, 'b1', 'j1');
  const before = schema(db), rows = () => db.prepare('SELECT id FROM backups ORDER BY id').all().map(row => row.id);
  const result = migrate(db, { file, list: upTo(35), log: quiet });
  assert.deepEqual([result.from, result.to], [34, 35]);
  for (const row of before) assert.deepEqual(schema(db).find(item => item.name === row.name), row, `${row.name} keeps its definition`);
  assert.deepEqual(schema(db).map(row => row.name).filter(name => !before.some(row => row.name === name)).sort(), ['storage_check_changes', ...triggers].sort());
  assert.deepEqual(rows(), ['b1']);
  assert.equal(counter(db), 0);
  ours.up(db);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM storage_check_changes').get().n, 1, 'running the migration again keeps one counter row');
  const messages = [];
  assert.deepEqual(migrate(db, { file, list: upTo(34), log: message => messages.push(message) }), { from: 35, to: 35, snapshot: null });
  assert.match(messages.join('\n'), /only adds compatible objects/);
  assert.throws(() => db.prepare('INSERT INTO storage_check_changes VALUES(2,0)').run(), /CHECK/);
}));

test('every change the storage check summary reads moves the counter; reads of a running check, unrelated columns and a cascade do not slip past', () => withDatabase((db, file) => {
  migrate(db, { file, log: quiet });
  seed(db);
  const moves = (work, message) => { const start = counter(db); work(); assert.ok(counter(db) > start, message); };
  const stays = (work, message) => { const start = counter(db); work(); assert.equal(counter(db), start, message); };
  moves(() => addBackup(db, 'b1', 'j1'), 'a new backup');
  moves(() => addBackup(db, 'b2', 'j2'), 'another backup');
  moves(() => db.prepare("INSERT INTO backup_main_removed VALUES('b1','/fixture/b1',?)").run(at), 'a main package removed');
  moves(() => db.prepare("UPDATE backup_main_removed SET backup_id='b2' WHERE backup_id='b1'").run(), 'a removed record moved to another backup');
  stays(() => db.prepare("UPDATE backup_main_removed SET removed_at='later'").run(), 'a removed time');
  moves(() => db.prepare("DELETE FROM backup_main_removed WHERE backup_id='b2'").run(), 'a removed record taken back');
  moves(() => db.prepare("INSERT INTO backup_copies(backup_id,target_id,path,status,created_at,updated_at) VALUES('b1','t1','/c','pending',?,?)").run(at, at), 'a new copy');
  stays(() => db.prepare("UPDATE backup_copies SET attempts=attempts+1,status='pending',updated_at='later' WHERE backup_id='b1'").run(), 'a retry count with the same status');
  moves(() => db.prepare("UPDATE backup_copies SET status='verified' WHERE backup_id='b1'").run(), 'a copy status');
  moves(() => db.prepare("UPDATE backup_copies SET status='deleted' WHERE backup_id='b1'").run(), 'a copy removed');
  moves(() => db.prepare("DELETE FROM backup_copies WHERE backup_id='b1'").run(), 'a copy row deleted');
  stays(() => db.prepare("INSERT INTO storage_check_runs(id,trigger,state,started_at) VALUES('r1','manual','running',?)").run(at), 'a check starts');
  moves(() => db.prepare("INSERT INTO storage_check_runs(id,trigger,state,started_at,finished_at) VALUES('r0','manual','stopped',?,?)").run(at, at), 'a finished check added');
  const item = db.prepare("INSERT INTO storage_check_items(run_id,backup_id,target_id,role,path,size) VALUES(?,?,'env','main','/p',1)");
  stays(() => { item.run('r1', 'b1'); item.run('r1', 'b2'); }, 'items of a running check');
  stays(() => db.prepare("UPDATE storage_check_items SET state='passed',checked_at=? WHERE run_id='r1'").run(at), 'results of a running check');
  stays(() => db.prepare("UPDATE storage_check_items SET yields=yields+1 WHERE run_id='r1'").run(), 'a yield');
  moves(() => db.prepare("UPDATE storage_check_runs SET state='completed',finished_at=? WHERE id='r1'").run(at), 'a check ends');
  stays(() => db.prepare("UPDATE storage_check_runs SET passed=2 WHERE id='r1'").run(), 'stored run totals');
  moves(() => db.prepare("UPDATE storage_check_items SET state='damaged' WHERE run_id='r1' AND backup_id='b1'").run(), 'a result of a finished check');
  moves(() => db.prepare("UPDATE storage_check_items SET checked_at='later' WHERE run_id='r1' AND backup_id='b1'").run(), 'a check time of a finished check');
  moves(() => db.prepare("DELETE FROM storage_check_items WHERE run_id='r1' AND backup_id='b2'").run(), 'an item pruned from a finished check');
  moves(() => db.prepare("DELETE FROM storage_check_runs WHERE id='r1'").run(), 'a finished check and its items removed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM storage_check_items').get().n, 0);
  moves(() => db.prepare("DELETE FROM backups WHERE id='b2'").run(), 'a backup deleted');
  stays(() => db.prepare("UPDATE backups SET verified=0 WHERE id='b1'").run(), 'a verified flag');
}));

test('a database copy made the way the recovery kit makes it keeps the counter and its triggers', () => withDatabase(async (db, file, directory) => {
  migrate(db, { file, log: quiet });
  seed(db); addBackup(db, 'b1', 'j1');
  const copyFile = join(directory, 'kit-state.sqlite');
  await backup(db, copyFile);
  const copy = new DatabaseSync(copyFile);
  try {
    assert.deepEqual(copy.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'storage_check_changes_%' ORDER BY name").all().map(row => row.name), triggers);
    const start = copy.prepare('SELECT n FROM storage_check_changes').get().n;
    assert.equal(start, counter(db));
    copy.prepare("DELETE FROM backups WHERE id='b1'").run();
    assert.equal(copy.prepare('SELECT n FROM storage_check_changes').get().n, start + 1);
    assert.deepEqual(migrate(copy, { file: copyFile, log: quiet }), { from: schemaVersion, to: schemaVersion, snapshot: null });
  } finally { copy.close(); }
}));
