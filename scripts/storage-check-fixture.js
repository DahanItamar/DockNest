export const idleStorageCheck = Object.freeze({
  settings: { enabled: false, cadence: 'weekly', day: 0, time: '03:30', timeZone: 'UTC', nextDueAt: null },
  estimate: { items: 0, backups: 0, bytes: 0 },
  active: null,
  last: null,
  runs: [],
  targets: {},
  problems: { count: 0, items: [] },
});
