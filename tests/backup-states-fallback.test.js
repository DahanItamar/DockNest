import test from 'node:test';
import assert from 'node:assert/strict';
import { withBackupStates } from '../web/backup-states.js';

const at = day => `2026-01-0${day}T00:00:00.000Z`;
const state = {
  sites: [{ id: 'shop' }, { id: 'wiki' }, { id: 'new' }],
  backups: [{ id: 'b2', siteId: 'shop', capturedAt: at(2), size: 5, verified: 0, mainTarget: { id: 'nas' } }, { id: 'b1', siteId: 'shop', capturedAt: at(1), size: 4, verified: 1 }, { id: 'b3', siteId: 'wiki', capturedAt: at(1), size: 6, verified: 1, verification: { integrity: { status: 'failed' } } }],
  jobs: [{ id: 'j3', siteId: 'shop', type: 'scrub', status: 'completed', createdAt: at(4) }, { id: 'j2', siteId: 'shop', type: 'backup', status: 'recovery_required', createdAt: at(3) }, { id: 'j1', siteId: 'wiki', type: 'backup', status: 'failed', createdAt: at(3) }],
};

test('a server without the per-app state gets one from the lists', () => {
  const { backupStates } = withBackupStates(state);
  assert.deepEqual(backupStates.shop, { lastBackup: { id: 'b2', capturedAt: at(2), size: 5, targetId: 'nas', integrity: 'not-tested', downtimeSeconds: null }, lastGoodBackup: { id: 'b1', capturedAt: at(1) }, hasCheckedBackup: true, locked: true, failedBackupJob: { id: 'j2', status: 'recovery_required', createdAt: at(3) }, attentionJob: state.jobs[1] });
  assert.equal(backupStates.wiki.hasCheckedBackup, false);
  assert.equal(backupStates.wiki.lastBackup.integrity, 'failed');
  assert.equal(backupStates.wiki.attentionJob.id, 'j1');
  assert.deepEqual(backupStates.new, { lastBackup: null, lastGoodBackup: null, hasCheckedBackup: false, locked: false, failedBackupJob: null, attentionJob: null });
});

test('a move that needs recovery does not lock the app in the list state', () => {
  const { backupStates } = withBackupStates({ ...state, jobs: [{ id: 'j4', siteId: 'wiki', type: 'site-move', status: 'recovery_required', createdAt: at(4) }] });
  assert.equal(backupStates.wiki.locked, false);
});

test('the per-app state of the server is used as it is', () => {
  const served = { ...state, backupStates: { shop: { locked: false } } };
  assert.equal(withBackupStates(served), served);
});
