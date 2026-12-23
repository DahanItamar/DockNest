import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, migrations, compatFloor, schemaVersion, PACKAGE_CHECK_METHOD, REAL_INTEGRITY_CHECK } from '../src/migrations.js';

const quiet = () => {}, at = '2026-12-01T00:00:00.000Z', indexes = ['backup_verification_history_backup', 'backup_verification_real_checks'];
const upTo = version => migrations.filter(migration => migration.version <= version);
const schema = db => db.prepare('SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name').all().map(row => ({ ...row }));
const history = db => db.prepare('SELECT * FROM backup_verification_history ORDER BY id').all().map(row => ({ ...row }));
const plan = (db, sql) => db.prepare('EXPLAIN QUERY PLAN ' + sql).all('b').map(row => row.detail).join(' ');
const record = (db, status, method, kind = 'integrity') => db.prepare('INSERT INTO backup_verification_history(backup_id,kind,status,evidence,checked_at) VALUES(?,?,?,?,?)').run('b', kind, status, JSON.stringify({ status, method }), at);
async function withDatabase(version, work) {
  const directory = await mkdtemp(join(tmpdir(), 'docknest-history-')); let db;
  try {
    const file = join(directory, 'state.sqlite'); db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000;');
    migrate(db, { file, list: upTo(version), log: quiet });
    db.exec(`INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES('s','s','s.example.invalid',22,'root','k','f','${at}');INSERT INTO sites VALUES('a','s','a','{}','${at}');
      INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES('j','a','backup','completed','completed','${at}');INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,created_at) VALUES('b','a','j','${at}','p',1,'c','{}','${at}');`);
    record(db, 'passed', 'full AES-256-GCM authentication and SHA256');
    for (let round = 0; round < 3; round++) record(db, 'failed', PACKAGE_CHECK_METHOD);
    db.prepare("INSERT INTO backup_verification_history(backup_id,kind,status,evidence,checked_at) VALUES('b','application','failed','not json',?)").run(at);
    await work(db, file);
  } finally { db?.close(); await rm(directory, { recursive: true, force: true }); }
}

for (const version of [37, 38]) test(`a v${version} database gets the verification history indexes, keeps every row, and running it again changes nothing`, () => withDatabase(version, (db, file) => {
  const before = schema(db), rows = history(db), result = migrate(db, { file, log: quiet });
  assert.deepEqual([result.from, result.to], [version, schemaVersion]);
  assert.deepEqual(history(db), rows);
  const after = schema(db);
  assert.deepEqual(after.filter(row => !before.some(item => item.name === row.name)).map(row => row.name).filter(name => name.startsWith('backup_')), indexes);
  for (const row of before) assert.deepEqual(after.find(item => item.name === row.name), row, `${row.name} keeps its definition`);
  migrations.find(migration => migration.version === 39).up(db);
  assert.deepEqual(schema(db), after); assert.deepEqual(history(db), rows);
  assert.deepEqual(migrate(db, { file, log: quiet }), { from: schemaVersion, to: schemaVersion, snapshot: null });
  const real = `SELECT status FROM backup_verification_history INDEXED BY backup_verification_real_checks WHERE backup_id=? AND ${REAL_INTEGRITY_CHECK} ORDER BY id DESC LIMIT 1`;
  assert.equal(db.prepare(real).get('b').status, 'passed');
  assert.match(plan(db, real), /backup_verification_real_checks/);
  assert.match(plan(db, "SELECT 1 FROM backup_verification_history WHERE backup_id=? AND kind='application' AND status='passed'"), /backup_verification_history_backup/);
}));

test('migration 39 is compatible: a release on schema 37 still starts, records checks and deletes backups on the newer database', () => withDatabase(38, (db, file) => {
  assert.equal(compatFloor(migrations), 1);
  migrate(db, { file, log: quiet });
  assert.deepEqual(migrate(db, { file, list: upTo(37), log: quiet }), { from: schemaVersion, to: schemaVersion, snapshot: null });
  record(db, 'failed', 'full package authentication unavailable or failed');
  assert.equal(history(db).length, 6);
  db.prepare("DELETE FROM backups WHERE id='b'").run();
  assert.equal(history(db).length, 0);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
}));
