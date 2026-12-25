
export const STEPS = Object.freeze(['backup', 'prepare', 'apply', 'check_health', 'roll_back', 'finish']);
export const LABELS = Object.freeze({ backup: 'Backup', prepare: 'Prepare', apply: 'Apply', check_health: 'Check health', roll_back: 'Roll back', finish: 'Finish' });
export const STATES = Object.freeze(['queued', 'running', 'checking', 'rolling_back', 'done', 'needs_attention', 'cancelled']);
export const RESULTS = Object.freeze(['applied', 'rolled_back', 'failed', 'cancelled']);
export const TABS = Object.freeze(['compose', 'env', 'ports', 'image']);

export const PHASE_STEP = Object.freeze({ backup: 'backup', prepare: 'prepare', apply: 'apply', check_health: 'check_health', roll_back: 'roll_back', rollback_health: 'roll_back', finish: 'finish' });
export const JOB_PHASES = Object.freeze(['prepare', 'apply', 'check_health', 'roll_back', 'rollback_health', 'finish', 'recover']);
export const POLL_PHASES = Object.freeze(['check_health', 'rollback_health']);

export function stateFor(phase, outcome = null, started = true) {
  if (phase === 'attention') return 'needs_attention';
  if (phase === 'backup') return started ? 'running' : 'queued';
  if (phase === 'check_health') return 'checking';
  if (['roll_back', 'rollback_health'].includes(phase)) return 'rolling_back';
  if (phase === 'finish') return outcome === 'rolled_back' ? 'rolling_back' : outcome === 'applied' ? 'checking' : 'running';
  return 'running';
}

export const cancellable = edit => edit.result === null && !edit.progress?.applyStarted && ['backup', 'prepare'].includes(edit.progress?.phase ?? 'backup');

export const COPY = Object.freeze({ bytesPerSecond: 20 * 1024 * 1024, maxSeconds: 3 * 3600, restoreFactor: 1.5 });
export const copySeconds = (base, bytes, factor = 1) => Math.round(base + Math.min(COPY.maxSeconds * factor, Number.isSafeInteger(bytes) && bytes > 0 ? (bytes / COPY.bytesPerSecond) * factor : 0));
export const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const ENV_REFUSED_PREFIX = /^(COMPOSE_|DOCKER_|BUILDKIT_)/i;
export const LIMITS = Object.freeze({ fileBytes: 256 * 1024, files: 10, envKeys: 200, valueBytes: 8 * 1024, editsPerHour: 10, tokenMs: 15 * 60_000, timeLimit: { min: 60, max: 600, default: 120 } });

export const REASONS = Object.freeze({
  PRIVILEGE_ADDED: 'This change adds a privilege the app did not have. Change it by hand.',
  PATH_REFUSED: 'This change uses a folder outside the app or a protected path.',
  FILE_CHANGED: 'This file changed on the server. Reload it.',
  COMPOSE_INVALID: 'Docker Compose cannot read this change. Check the file and try again.',
  SERVICE_REMOVED: 'Removing a service is not supported. Remove it by hand.',
  PORT_IN_USE: 'This port is already in use on the server.',
  SERVICE_FROZEN: 'This service has host access. Change it by hand.',
  ENV_REFUSED: 'This environment key or value is not allowed.',
  COMPOSE_TOO_OLD: 'Update Docker Compose to 2.24 or newer.',
  FILE_TOO_LARGE: 'This file is larger than 256 KB.',
  PULL_FAILED: 'The new image could not be pulled. Nothing was changed.',
  DISK_FULL: 'The server does not have enough free disk space. Nothing was changed.',
  ROLLBACK_FAILED: 'The previous version could not be put back.',
  NOT_EDITABLE: 'This app cannot be edited here.',
  UNKNOWN_SETTING: 'This change uses a Compose setting DockNest cannot check. Change it by hand.',
  SYMLINK_REFUSED: 'A folder this change mounts goes through a symbolic link.',
  NO_ENV_FILE: 'This app has no environment file.',
  NOT_COMPOSE: 'This app is a single container, so it has no Compose file.',
  UNSUPPORTED_CONTAINER: 'This container uses settings DockNest cannot recreate. Change it by hand.',
  SITE_BUSY: 'Another DockNest task is working on this app. Try again in a minute.',
  INVALID_REQUEST: 'The server did not accept this change.',
  NO_JOURNAL: 'This change was not prepared on the server.',
  MAINTENANCE_FAILED: 'The maintenance page could not be switched.',
  APPLY_FAILED: 'Docker could not start the changed app.',
  FAILED: 'Safe Edit could not run on the server.',
  DATA_NOT_LOCAL: 'This app keeps data on a volume DockNest cannot copy, so an image change cannot be undone safely. Change the image by hand.',
  STORAGE_MOUNTED: 'Other storage is mounted inside the data of this app and cannot be left out in Folders. Unmount it on the server or move its data to a local disk, then try again.',
  STORAGE_UNDECIDED: 'Other storage is mounted inside the data of this app. Open the app settings, go to Folders, choose External storage or Temporary data for it, then try again.',
  STORAGE_UNSELECTED: 'A container that is not part of this app in DockNest uses other storage. Add it to the app, choose External storage or Temporary data under Folders, then try again.',
  STORAGE_SILENT: 'Storage that this app uses does not answer or cannot be opened, so the app could not start again after a change. Check its connection, then try again.',
  OWN_SITE: 'This is DockNest itself. Update it with the DockNest upgrade, not Safe Edit.',
  DATA_TOO_LARGE: 'The app\'s data is too large to copy safely within the time limit, so an image change cannot be undone safely. Change the image by hand.',
  DATA_UNREADABLE: 'Some of the app\'s data cannot be read, so it cannot be copied safely. Change the image by hand.',
  YAML_REFUSED: 'This change uses YAML that DockNest cannot check safely (an escaped or complex key, a top-level merge or flow mapping). Change it by hand.',
  DATA_COPY_SPACE: 'Not enough free disk space for the safety copy. Nothing was changed.',
  ISOLATION_FAILED: 'DockNest could not read this app\'s Compose files in an isolated view of the server, so it cannot check a change safely. Change it by hand.',
  COMPOSE_UNDECLARED: 'Docker Compose read a service, volume, config or secret that the changed files do not list themselves (an include or extends). Change it by hand.',
});
export const REVIEW_CODES = Object.freeze(['PRIVILEGE_ADDED', 'PATH_REFUSED', 'FILE_CHANGED', 'COMPOSE_INVALID', 'SERVICE_REMOVED', 'PORT_IN_USE', 'SERVICE_FROZEN', 'ENV_REFUSED', 'COMPOSE_TOO_OLD', 'FILE_TOO_LARGE', 'UNKNOWN_SETTING', 'SYMLINK_REFUSED', 'NO_ENV_FILE', 'NOT_COMPOSE', 'UNSUPPORTED_CONTAINER', 'INVALID_REQUEST', 'DATA_NOT_LOCAL', 'STORAGE_MOUNTED', 'STORAGE_UNDECIDED', 'STORAGE_UNSELECTED', 'STORAGE_SILENT', 'OWN_SITE', 'DATA_TOO_LARGE', 'DATA_UNREADABLE', 'YAML_REFUSED', 'ISOLATION_FAILED', 'COMPOSE_UNDECLARED']);
export const CHANGE_STORAGE_CODES = Object.freeze(['STORAGE_MOUNTED', 'STORAGE_UNDECIDED', 'STORAGE_UNSELECTED', 'STORAGE_SILENT']);
const STORAGE_CODES = Object.freeze([...CHANGE_STORAGE_CODES, 'ROLLBACK_MOUNTED', 'ROLLBACK_MOVED', 'ROLLBACK_BLOCKED', 'ROLLBACK_SEARCH', 'ROLLBACK_SILENT', 'FINISH_SILENT', 'FOLDER_MISSING']);
export const FIELD = /^[A-Za-z0-9_.\-[\]]{1,200}$/;
export const reasonFor = (code, fallback = 'The change could not be checked. Try again.') => (Object.hasOwn(REASONS, code) ? REASONS[code] : fallback);
export const helperCode = value => (typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,39}$/.test(value) ? (value === 'FILE_CHANGED_APPLY' ? 'FILE_CHANGED' : value) : null);

const shownFolder = folder => (typeof folder === 'string' && /^\/[^\p{C}]{1,400}$/u.test(folder) ? (folder.length > 100 ? '...' + folder.slice(-97) : folder) : null);
export function mountedFolder(code, folders) {
  const folder = STORAGE_CODES.includes(code) && Array.isArray(folders) ? shownFolder(folders[0]) : null;
  return folder ? ` Folder: ${folder}.` : '';
}
export function movedFolder(moved) {
  const [from, to] = Array.isArray(moved) ? [shownFolder(moved[0]?.from), shownFolder(moved[0]?.to)] : [];
  return from && to ? ` The new version moved the left-out folder ${from}. It is now ${to}. Move it back if the app needs it${moved.length > 1 ? `. ${moved.length} left-out folders were moved in all` : ''}.` : '';
}

export const SAY = Object.freeze({
  backupFailed: 'The backup before the change did not finish. Nothing was changed.',
  filesChangedDuringBackup: 'The files changed during the backup.',
  unreachable: 'The server could not be reached.',
  unreachableNothing: 'The server could not be reached. Nothing was changed.',
  applyFailed: 'The change could not be applied.',
  restartedNothing: 'DockNest restarted before the change was written. Nothing was changed.',
  restartedUndone: 'DockNest restarted during the change, so it was undone.',
  unreachableUndone: 'The server could not be reached during the change, so it was undone.',
  unhealthy: seconds => `The app did not become healthy in ${seconds % 60 === 0 ? `${seconds / 60} minute${seconds === 60 ? '' : 's'}` : `${seconds} seconds`}.`,
  previousUnhealthy: 'The previous version did not become healthy either. The app stays behind the maintenance page.',
  rollbackFailed: 'The previous version could not be put back. The app stays behind the maintenance page.',
  rollbackMounted: 'Other storage is mounted inside the data of this app, so the previous version was not put back. Unmount it on the server, then press Try again. The app stays behind the maintenance page.',
  rollbackMoved: 'The data folder is not on the same storage as before, so the previous version was not put back. Unmount the disk that covers it, or mount its own disk again, then press Try again.',
  rollbackSilent: 'Storage of this app does not answer or cannot be opened, so the previous version was not started. Check its connection, or unmount it on the server if it is gone, then press Try again.',
  rollbackBlocked: 'The new version changed folders or links around a left-out folder, so the previous version was not put back. Move the folder named below away on the server, then press Try again.',
  rollbackSearch: 'DockNest could not find a left-out folder that the new version moved or deleted, so the previous version was not put back. Move it back to its place on the server, then press Try again.',
  dataCopySpace: 'Not enough free disk space for the safety copy. Nothing was changed.',
  dataCopyKept: 'A safety copy of the data is kept on the server.',
  applyFailedUndone: 'The change could not be applied, so it was undone.',
  finishFailed: 'The maintenance page could not be turned off.',
  finishSilent: 'The change was not made, but the app is stopped because its storage does not answer. Check its connection, or unmount it on the server if it is gone',
  folderMissing: 'A folder this app uses does not exist, so the app was not started again. Connect its storage, or create an empty folder there',
  retriesItself: '. DockNest tries again by itself.',
  pressTryAgain: ', then press Try again.',
  startedLater: 'The app was started again.',
  uncheckedWrite: 'DockNest could not check whether the change was written.',
  uncheckedHealth: 'The server could not be reached. The health check could not finish.',
  healthStopped: 'The health check could not finish.',
  changeUnchecked: 'The change was made, but DockNest could not check that it is healthy. The app stays behind the maintenance page.',
  previousUnchecked: 'The previous version was put back, but DockNest could not check that it is healthy. The app stays behind the maintenance page.',
  cleanupFailed: 'The change was not made, but DockNest could not finish cleaning up. The app may be stopped and the maintenance page may still be up.',
  restoreCleanupFailed: 'The backup was restored, but DockNest could not finish cleaning up. It tries again by itself. The maintenance page stays up.',
  cancelled: 'The change was cancelled before anything was written.',
  restoredBackup: 'The backup from before the change was restored through the normal restore. Check the app, then turn off its maintenance page.',
  siteGone: 'This app was removed from active apps.',
});

export const interruptedChange = reason => [SAY.restartedUndone, SAY.unreachableUndone, SAY.uncheckedHealth, SAY.healthStopped].includes(reason);
export const stoppedText = ({ code, folder }, end) => (code === 'FOLDER_MISSING' ? SAY.folderMissing : SAY.finishSilent) + end + folder;
export const finishProblem = progress => (progress.restoredBackup ? ['restored', SAY.restoreCleanupFailed] : progress.outcome === 'applied' ? ['live', SAY.finishFailed] : progress.outcome === 'rolled_back' ? ['undone', SAY.finishFailed] : progress.finishSilent ? ['unchanged', stoppedText(progress.finishSilent, SAY.pressTryAgain)] : ['unchanged', SAY.cleanupFailed]);

export function changesRecord({ tabs, changed = [], envChanged = {}, hashes = [], imageChanged = false, undoOf = null }) {
  const record = { tabs: [...new Set(tabs)].filter(tab => TABS.includes(tab)), changed: changed.filter(path => FIELD.test(path)).slice(0, 200), env: { added: [...(envChanged.added ?? [])], replaced: [...(envChanged.replaced ?? [])], removed: [...(envChanged.removed ?? [])] }, files: hashes.map(({ path, before, after }) => ({ path: String(path).slice(0, 512), before, after })), imageChanged: !!imageChanged, ...(typeof undoOf === 'string' && /^[0-9a-f-]{36}$/.test(undoOf) ? { undoOf } : {}) };
  for (const key of ['added', 'replaced', 'removed']) record.env[key] = record.env[key].filter(name => ENV_KEY.test(name)).slice(0, 200);
  while (JSON.stringify(record).length > 4096 && record.changed.length) { record.changed.pop(); record.truncated = true; }
  while (JSON.stringify(record).length > 4096 && record.files.length) { record.files.pop(); record.truncated = true; }
  for (const key of ['added', 'replaced', 'removed']) while (JSON.stringify(record).length > 4096 && record.env[key].length) { record.env[key].pop(); record.truncated = true; }
  return record;
}

export function tabsUsed({ files = [], env = [], changed = [] }) {
  const tabs = new Set();
  if (files.length) tabs.add('compose');
  if (env.length) tabs.add('env');
  if (changed.some(path => /\.image$/.test(path))) tabs.add('image');
  if (changed.some(path => /\.ports(\.|\[|$)/.test(path))) tabs.add('ports');
  return [...tabs];
}

const names = list => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
export const sharedText = (key, services) => `${key} is used by ${names(services)}. ${services.length === 2 ? 'Both lose it.' : services.length === 3 ? 'All three lose it.' : `All ${services.length} lose it.`}`;
export const removedText = (key, fileName) => `${key} is ${fileName ? `deleted from the ${fileName} file` : 'removed from the container'}. Restoring the backup brings it back.`;
export const passThroughText = (key, services) => `${names(services)} ${services.length === 1 ? 'passes' : 'pass'} ${key} through from the server. After removal ${services.length === 1 ? 'it starts' : 'they start'} without it.`;
export const unsetText = key => `${key} is not set in the environment file, and the Compose file needs it. Set it first.`;
export const NO_UNDO = 'The Compose files are too large to keep a copy, so this change cannot be undone afterwards.';
export const UNDO_MAX_BYTES = 3_000_000;
export const requiredText = (key, fileName) => `${key} is required by ${fileName} and has no default. Edit the file first.`;
export const UNDO = Object.freeze({
  changed: 'The Compose file changed outside DockNest since this edit. Undoing now would overwrite those changes.',
  newer: 'A newer change was made. Undo that one first.',
  unavailable: 'This change cannot be undone.',
});
