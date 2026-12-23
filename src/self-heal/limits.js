export const LIMITS = Object.freeze({
  maxRestarts: Object.freeze({ min: 1, max: 10, default: 3 }),
  windowMinutes: Object.freeze({ min: 10, max: 1440, default: 60 }),
});
export const MIN_GAP_MS = 60_000;
export const THROTTLE_MS = 10_000;
export const SETTLE_MS = 120_000;
export const WATCH_PER_SERVER = 50;
export const KEEP_DAYS = 90;
export const timing = { minGapMs: MIN_GAP_MS, throttleMs: THROTTLE_MS, settleMs: SETTLE_MS };
export const STREAM = Object.freeze({ keepaliveMs: 15_000, keepaliveMisses: 3, backoffStartMs: 5_000, backoffMaxMs: 300_000, steadyMs: 60_000, lineBytes: 4096, bufferBytes: 65_536 });
export const CONTAINER = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
export const CONTAINER_ID = /^[a-f0-9]{64}$/;
export const STATUSES = Object.freeze(['healthy', 'unhealthy', 'starting']);

export function backoffMs(attempt, random = Math.random) {
  const base = Math.min(STREAM.backoffMaxMs, STREAM.backoffStartMs * 2 ** Math.max(0, Math.min(attempt, 16)));
  return Math.min(STREAM.backoffMaxMs, Math.max(1000, Math.round(base * (0.8 + 0.4 * random()))));
}

export const TRANSIENT = new Set(['site_busy', 'work_queued', 'moving', 'maintenance', 'settling', 'deployment_hold']);
export const RETRYABLE = new Set(['unreachable', 'locked', 'maintenance_flag', 'cleanup', 'not_started']);
export const UNKNOWN = Object.freeze(['unconfirmed', 'interrupted']);
export const REASONS = Object.freeze({
  site_busy: 'DockNest was working on this app.',
  work_queued: 'A backup or change for this app was waiting, so the restart stepped aside.',
  moving: 'The app is being moved.',
  maintenance: 'The app was in maintenance.',
  settling: 'DockNest work on this app had just finished; containers get 2 minutes to start.',
  deployment_hold: 'DockNest was being updated.',
  locked: 'Another DockNest step held the app lock on the server.',
  maintenance_flag: 'The app was in maintenance on the server.',
  cleanup: 'A server cleanup was running.',
  not_unhealthy: 'The container was no longer unhealthy.',
  not_running: 'The container was not running.',
  labels: 'The container is no longer the one this app watches.',
  recreated: 'Container recreated.',
  missing: 'The container was not found on the server.',
  disabled: 'Self-heal was turned off.',
  removed: 'The app was removed.',
  unreachable: 'The server could not be reached.',
  unavailable: 'Self-heal is not available in this worker.',
  not_started: 'The server reported an error before the restart, so nothing was restarted.',
  interrupted: 'DockNest stopped during the restart, so the result is unknown.',
  unconfirmed: 'The restart may have run. DockNest did not get its result, so the result is unknown.',
  limit: 'Restart limit reached for this window.',
  timeout: 'The restart did not finish in 2 minutes.',
  exit_1: 'Docker could not restart the container.',
  exit_125: 'Docker refused the restart command.',
  exit_126: 'Docker could not run the restart command.',
  exit_127: 'Docker was not found on the server.',
  exit_137: 'The restart was stopped before it finished.',
  exit_other: 'Docker could not restart the container.',
});
export const reasonText = code => (code && Object.hasOwn(REASONS, code) ? REASONS[code] : null);
export const NOT_WATCHING = Object.freeze({
  recreated: 'container recreated',
  host_key: 'the server SSH host key does not match the pinned key',
  unreachable: 'the server cannot be reached; DockNest keeps trying',
  docker_events: 'Docker events could not be read on the server',
  stream_ended: 'the event stream ended; DockNest reconnects',
  worker_offline: 'the DockNest worker is not running',
  no_healthcheck: 'no container in this app has a health check',
  static: 'static websites have no containers',
  too_many: 'this server already has 50 watched containers',
});
