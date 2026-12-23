import test from 'node:test';
import assert from 'node:assert/strict';

import {
  STORAGE_ERRORS,
  storageError,
  copyLines,
  lastPackageLines,
  siteStorageSummary,
  usageLines,
  removalAdvice,
  sourceText,
  sourceUsable
} from '../web/copies/model.js';

test('a main and a copy, or two copies, on the same folder are named in the error', () => {
  assert.deepEqual(storageError({ code: 'copy_equals_main', data: { copyName: 'USB disk', mainName: 'NAS share' } }), {
    reason: '"USB disk" and the main destination "NAS share" use the same folder.',
    action: 'Remove the copy on "USB disk" from this app, or choose a destination on another folder.'
  });
  assert.deepEqual(storageError({ code: 'duplicate_copy', data: { copyName: 'USB disk', otherName: 'Backup folder' } }), {
    reason: '"Backup folder" and "USB disk" use the same folder.',
    action: 'Keep only one of them as a copy, or choose a destination on another folder.'
  });
  assert.deepEqual(storageError({ code: 'copy_equals_main', data: {} }), STORAGE_ERRORS.copy_equals_main);
});

test('storageError maps known error codes and falls back cleanly', () => {
  for (const [code, expected] of Object.entries(STORAGE_ERRORS)) {
    assert.deepEqual(storageError({ code, message: 'ignored' }), expected);
  }
  assert.deepEqual(storageError({ code: 'other', message: 'Disk full' }), {
    reason: 'Disk full',
    action: 'Check the choices and try again.'
  });
  for (const input of [{ code: 'other' }, { message: '' }, {}, null, undefined]) {
    assert.deepEqual(storageError(input), {
      reason: 'Storage could not be saved.',
      action: 'Check the choices and try again.'
    });
  }
});

test('copyLines returns empty when copies are missing or empty', () => {
  const mainTarget = { id: 'm1', name: 'Local', mode: 'local' };
  assert.deepEqual(copyLines({ mainTarget, copies: [] }), []);
  assert.deepEqual(copyLines({ mainTarget, copies: null }), []);
  assert.deepEqual(copyLines({ mainTarget }), []);
});

test('copyLines formats main target, copy statuses, and removed destinations', () => {
  const backup = {
    mainTarget: { id: 'm1', name: 'Primary', mode: 'local' },
    mainRemoved: false,
    copies: [
      { targetId: 't1', name: 'Vault', mode: 's3', status: 'verified' },
      { targetId: 't2', name: 'NAS', mode: 'sftp', status: 'copying' },
      { targetId: 't3', name: 'Cold', mode: 's3', status: 'pending' },
      { targetId: 't4', name: 'Mirror', mode: 'sftp', status: 'failed' },
      { targetId: 't5', name: 'Old', mode: null, status: 'gave_up' },
      { targetId: 't6', name: 'Other', mode: 'local', status: 'unexpected' }
    ]
  };
  const lines = copyLines(backup);
  assert.deepEqual(lines[0], {
    key: 'main:m1',
    name: 'Primary',
    state: 'success',
    word: 'Main'
  });
  assert.deepEqual(
    lines.slice(1).map(({ key, name, state, word }) => ({ key, name, state, word })),
    [
      { key: 't1', name: 'Vault', state: 'success', word: 'Verified' },
      { key: 't2', name: 'NAS', state: 'running', word: 'Copying' },
      { key: 't3', name: 'Cold', state: 'queued', word: 'Waiting' },
      { key: 't4', name: 'Mirror', state: 'needs-review', word: 'Missing, retrying' },
      { key: 't5', name: 'Old (removed)', state: 'failed', word: 'Missing, gave up' },
      { key: 't6', name: 'Other', state: 'queued', word: 'Waiting' }
    ]
  );
  assert.equal(lines[1].copy, backup.copies[0]);

  const removedMain = copyLines({
    mainTarget: { id: 'm2', name: 'Gone', mode: null },
    mainRemoved: true,
    copies: [{ targetId: 't1', name: 'Vault', mode: 's3', status: 'verified' }]
  });
  assert.deepEqual(removedMain[0], {
    key: 'main:m2',
    name: 'Gone (removed)',
    state: 'queued',
    word: 'Main removed'
  });

  const withoutMain = copyLines({
    copies: [{ targetId: 't1', name: 'Vault', mode: 's3', status: 'verified' }]
  });
  assert.equal(withoutMain.length, 1);
  assert.equal(withoutMain[0].key, 't1');
});

test('siteStorageSummary summarizes storage configuration and missing state', () => {
  assert.equal(siteStorageSummary({}), null);
  assert.equal(siteStorageSummary({ storage: null }), null);
  assert.deepEqual(siteStorageSummary({ storage: {} }), {
    main: 'Default destination',
    copies: 'No extra copies',
    missing: false
  });
  assert.deepEqual(
    siteStorageSummary({
      storage: { mainTargetId: null, copyTargetIds: 'bad', copyMissing: 0 }
    }),
    {
      main: 'Default destination',
      copies: 'No extra copies',
      missing: false
    }
  );
  assert.deepEqual(
    siteStorageSummary({
      storage: { mainTargetId: 't1', copyTargetIds: ['c1'], copyMissing: true }
    }),
    {
      main: 'Own destination',
      copies: '1 extra copy',
      missing: true
    }
  );
  assert.deepEqual(
    siteStorageSummary({
      storage: { mainTargetId: 't1', copyTargetIds: ['c1', 'c2'], copyMissing: 1 }
    }),
    {
      main: 'Own destination',
      copies: '2 extra copies',
      missing: true
    }
  );
});

test('the last packages are named as deleted or as no longer restorable', () => {
  assert.deepEqual(lastPackageLines({}), []);
  assert.deepEqual(lastPackageLines({ onlyPackageBackups: 1 }), ['1 backup exists only here and will be lost']);
  assert.deepEqual(lastPackageLines({ onlyPackageBackups: 1, unrestorableBackups: 1 }), ['1 backup can no longer be restored without the copies here']);
  assert.deepEqual(lastPackageLines({ onlyPackageBackups: 5, unrestorableBackups: 3 }), ['2 backups exist only here and will be lost', '3 backups can no longer be restored without the copies here']);
});

test('usageLines formats singular, plural, and empty usage details in order', () => {
  let sizeCalls = 0;
  const size = bytes => {
    sizeCalls += 1;
    return bytes + ' B';
  };
  assert.deepEqual(usageLines({}, size), []);
  assert.equal(sizeCalls, 0);

  assert.deepEqual(
    usageLines(
      {
        copies: 1,
        copyBackups: 1,
        bytes: 512,
        copyForSites: [{ name: 'App' }],
        onlyPackageBackups: 1,
        isDefault: true,
        mainBackups: 1,
        recoveryKits: 1,
        mainForSites: [{ name: 'App' }]
      },
      size
    ),
    [
      '1 copy of 1 backup (512 B)',
      'Extra copy destination for 1 app: App',
      '1 backup exists only here and will be lost',
      'This is the default destination.',
      '1 backup keeps its main copy here',
      '1 recovery kit stored here',
      'Main destination for 1 app: App'
    ]
  );
  assert.equal(sizeCalls, 1);

  assert.deepEqual(
    usageLines(
      {
        copies: 2,
        copyBackups: 3,
        bytes: 2048,
        copyForSites: [{ name: 'Alpha' }, { name: 'Beta' }],
        onlyPackageBackups: 2,
        isDefault: false,
        mainBackups: 4,
        recoveryKits: 2,
        mainForSites: [{ name: 'Gamma' }, { name: 'Delta' }]
      },
      size
    ),
    [
      '2 copies of 3 backups (2048 B)',
      'Extra copy destination for 2 apps: Alpha, Beta',
      '2 backups exist only here and will be lost',
      '4 backups keep their main copy here',
      '2 recovery kits stored here',
      'Main destination for 2 apps: Gamma, Delta'
    ]
  );
});

test('removalAdvice builds ordered steps and main/copies flags', () => {
  assert.deepEqual(
    removalAdvice({
      isDefault: false,
      mainBackups: 0,
      mainForSites: [],
      copies: 0,
      copyForSites: []
    }),
    { steps: '', canDeleteCopies: false, deleteLabel: null, main: false }
  );
  assert.deepEqual(removalAdvice({}), {
    steps: '',
    canDeleteCopies: false,
    deleteLabel: null,
    main: false
  });
  assert.deepEqual(removalAdvice({ isDefault: true }), {
    steps: 'Choose another default destination first (Use for backups).',
    canDeleteCopies: false,
    deleteLabel: null,
    main: true
  });
  assert.deepEqual(removalAdvice({ mainForSites: [{ name: 'App' }] }), {
    steps: 'Change those apps to another main destination.',
    canDeleteCopies: false,
    deleteLabel: null,
    main: true
  });
  assert.deepEqual(removalAdvice({ mainBackups: 2 }), {
    steps: 'Backups with their main copy here are removed by retention; they are not touched.',
    canDeleteCopies: false,
    deleteLabel: null,
    main: true
  });
  assert.deepEqual(removalAdvice({ copies: 1 }), {
    steps: 'Deleting copies keeps each backup’s main copy.',
    canDeleteCopies: true,
    deleteLabel: 'Delete copies',
    main: false
  });
  assert.deepEqual(removalAdvice({ copyForSites: [{ name: 'App' }] }), {
    steps: 'Deleting copies keeps each backup’s main copy.',
    canDeleteCopies: true,
    deleteLabel: 'Delete copies',
    main: false
  });
  assert.deepEqual(
    removalAdvice({
      isDefault: true,
      mainForSites: [{ name: 'App' }],
      mainBackups: 2,
      copies: 3
    }),
    {
      steps:
        'Choose another default destination first (Use for backups). Change those apps to another main destination. Backups with their main copy here are removed by retention; they are not touched. Deleting copies keeps each backup’s main copy.',
      canDeleteCopies: true,
      deleteLabel: 'Delete copies',
      main: true
    }
  );
});

test('sourceText formats role and non-verified status', () => {
  assert.equal(sourceText({ name: 'Local', role: 'main', status: 'verified' }), 'Local (main)');
  assert.equal(sourceText({ name: 'Local', role: 'main' }), 'Local (main)');
  assert.equal(sourceText({ name: 'Offsite', role: 'copy', status: 'verified' }), 'Offsite (copy)');
  assert.equal(sourceText({ name: 'Offsite', role: 'copy', status: 'failed' }), 'Offsite (copy), failed');
  assert.equal(sourceText({ name: 'Offsite', role: 'copy', status: 'gave_up' }), 'Offsite (copy), gave up');
  assert.equal(sourceText({ name: 'Local', role: 'main', status: 'needs_check' }), 'Local (main), needs check');
});

test('sourceUsable allows verified sources and main role sources', () => {
  assert.equal(sourceUsable({ role: 'main', status: 'verified' }), true);
  assert.equal(sourceUsable({ role: 'main', status: 'failed' }), true);
  assert.equal(sourceUsable({ role: 'main' }), true);
  assert.equal(sourceUsable({ role: 'copy', status: 'verified' }), true);
  for (const status of ['pending', 'copying', 'failed', 'gave_up', undefined]) {
    assert.equal(sourceUsable({ role: 'copy', status }), false);
  }
});

test('removalAdvice explains copies DockNest could not delete and offers to try again', () => {
  const stuck = removalAdvice({ copies: 2, copiesDeleting: 2, copiesNotDeleted: 2, copyForSites: [] });
  assert.equal(stuck.canDeleteCopies, true);
  assert.equal(stuck.deleteLabel, 'Try deleting again');
  assert.equal(stuck.steps, 'DockNest could not delete 2 copies here. Select Test to check that DockNest can still reach this destination and delete files on it, or delete those files on the storage yourself. DockNest tries again every 15 minutes, or select Try deleting again.');
  const waiting = removalAdvice({ copies: 3, copiesDeleting: 3, copiesNotDeleted: 0, copyForSites: [] });
  assert.deepEqual(waiting, { steps: 'Remove the destination again when the copies are deleted.', canDeleteCopies: false, deleteLabel: null, main: false });
  const mixed = removalAdvice({ copies: 3, copiesDeleting: 1, copiesNotDeleted: 1, copyForSites: [] });
  assert.equal(mixed.deleteLabel, 'Delete copies');
  assert.match(mixed.steps, /^DockNest could not delete 1 copy here\. .* Deleting copies keeps each backup’s main copy\.$/);
  assert.deepEqual(usageLines({ copies: 2, copyBackups: 2, bytes: 10, copiesDeleting: 2, copiesNotDeleted: 2 }, value => value + ' B'), ['2 copies of 2 backups (10 B)', '2 copies could not be deleted yet']);
  assert.deepEqual(usageLines({ copies: 2, copyBackups: 2, bytes: 10, copiesDeleting: 2, copiesNotDeleted: 0 }, value => value + ' B'), ['2 copies of 2 backups (10 B)', '2 copies being deleted now']);
});

test('removalAdvice says when copies wait for the destination settings and when files could not be removed', () => {
  const unavailable = removalAdvice({ copies: 1, copiesDeleting: 1, copiesNotDeleted: 1, copiesDestinationUnavailable: 1, copyForSites: [] });
  assert.equal(unavailable.deleteLabel, 'Try deleting again');
  assert.equal(unavailable.steps, 'DockNest cannot delete 1 copy here because the connection settings of this destination are missing. Edit the destination and connect it again, then select Try deleting again.');
  const both = removalAdvice({ copies: 3, copiesDeleting: 3, copiesNotDeleted: 3, copiesDestinationUnavailable: 1, copyForSites: [] });
  assert.match(both.steps, /^DockNest cannot delete 1 copy here because .* DockNest could not delete 2 copies here\. /);
  assert.doesNotMatch(both.steps, /Remove the destination again/);
});

test('copies kept while another destination that may share the storage is offline name that destination and the way out', () => {
  const base = { copies: 2, copiesDeleting: 2, copiesNotDeleted: 2, copiesDestinationUnavailable: 0, copiesWaitingForOther: 2, mainForSites: [], copyForSites: [], mainBackups: 0, isDefault: false };
  assert.equal(removalAdvice({ ...base, waitingFor: [{ id: 'a', name: 'USB disk', folder: true }] }).steps, 'DockNest keeps 2 copies here until it can reach "USB disk", which may hold the main backups in the same place. Reconnect "USB disk", or if it is gone for good select Remove the records only on "USB disk".');
  assert.equal(removalAdvice({ ...base, waitingFor: [{ id: 'b', name: 'Offsite box', folder: false }] }).steps, 'DockNest keeps 2 copies here until it can reach "Offsite box", which may hold the main backups in the same place. Reconnect "Offsite box", or if it is gone for good delete those copy files on this storage yourself.');
  assert.equal(removalAdvice({ ...base, waitingFor: [{ id: 'a', name: 'USB disk', folder: true }] }).deleteLabel, 'Try deleting again');
});
