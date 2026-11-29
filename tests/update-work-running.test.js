// The Update Center tells a running backup apart from a recovery review (3.0.5). A backup in progress has a 'prepared'
// publication record until it is published; that blocked the update as "Resolve recovery review first" although nothing
// needed review. Now it reads as work in progress, and the same record left by a job that stopped still needs review.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { recoveryReviewPending, workRunning } from '../src/updates/requests.js';

function database() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE jobs (id TEXT PRIMARY KEY, status TEXT NOT NULL);
    CREATE TABLE restores (id TEXT PRIMARY KEY, status TEXT NOT NULL);
    CREATE TABLE artifact_operations (backup_id TEXT PRIMARY KEY, job_id TEXT NOT NULL, state TEXT NOT NULL);
    CREATE TABLE retention_operations (backup_id TEXT PRIMARY KEY);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);`);
  return db;
}

test('a backup in progress with its prepared publication is work running, not a recovery review', () => {
  const db = database();
  db.prepare("INSERT INTO jobs VALUES('job','running')").run();
  db.prepare("INSERT INTO artifact_operations VALUES('backup','job','prepared')").run();
  assert.equal(recoveryReviewPending(db), false);
  assert.equal(workRunning(db), true);
});

test('the same record from a job that is no longer running still needs review', () => {
  for (const status of ['failed', 'cancelled', 'completed', 'recovery_required']) {
    const db = database();
    db.prepare('INSERT INTO jobs VALUES(?,?)').run('job', status);
    db.prepare("INSERT INTO artifact_operations VALUES('backup','job','authenticated')").run();
    assert.equal(recoveryReviewPending(db), true, status);
  }
  const orphan = database();
  orphan.prepare("INSERT INTO artifact_operations VALUES('backup','gone','prepared')").run();
  assert.equal(recoveryReviewPending(orphan), true);
});

test('queued jobs, Safe Edit steps and self-heal work count as running; finished ones do not', () => {
  for (const status of ['queued', 'running', 'edit_running', 'heal_waiting']) {
    const db = database(); db.prepare('INSERT INTO jobs VALUES(?,?)').run('job', status);
    assert.equal(workRunning(db), true, status);
  }
  const idle = database(); idle.prepare("INSERT INTO jobs VALUES('job','completed')").run();
  assert.equal(workRunning(idle), false);
  assert.equal(recoveryReviewPending(idle), false);
});
