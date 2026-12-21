export const NAS_NAMES = Object.freeze({ unraid: 'Unraid NAS', synology: 'Synology NAS', truenas: 'TrueNAS NAS' });
export const nasName = kind => (Object.hasOwn(NAS_NAMES, kind) ? NAS_NAMES[kind] : null);
export const NAS_TYPES = Object.freeze([['', 'Linux server'], ['truenas', 'TrueNAS SCALE']]);
export const nasTypes = (gates = {}) => Object.freeze([['', 'Linux server'], ...(gates.unraid ? [['unraid', 'Unraid']] : []), ...(gates.synology ? [['synology', 'Synology DSM']] : []), ['truenas', 'TrueNAS SCALE']]);

export const reportTag = server => { const kind = server?.capabilities?.nas?.kind; return kind === 'synology' || kind === 'unraid' ? kind : undefined; };

export const MANAGER_LABELS = Object.freeze({
  'unraid-template': 'Unraid template',
  'unraid-compose-manager': 'Compose Manager project',
  'synology-project': 'Container Manager project',
  'truenas-app': 'TrueNAS app',
});
export const MANAGER_NOTES = Object.freeze({
  'unraid-template': 'the Docker page keeps managing it',
  'unraid-compose-manager': 'managed by the Compose Manager plugin',
  'synology-project': 'managed by Container Manager',
  'truenas-app': 'managed by the TrueNAS Apps page',
});
export function groupManager(containers) {
  for (const container of containers || []) { const manager = container?.nasApp?.manager; if (Object.hasOwn(MANAGER_LABELS, manager)) return manager; }
  return null;
}
export const MANAGER_HEADINGS = Object.freeze({ 'unraid-template': 'Unraid templates', 'unraid-compose-manager': 'Compose Manager', 'synology-project': 'Container Manager projects', 'truenas-app': 'TrueNAS apps', other: 'Other apps' });
export const headingKey = group => (Object.hasOwn(MANAGER_LABELS, group?.nasManager) ? group.nasManager : 'other');
const HEADING_ORDER = Object.keys(MANAGER_HEADINGS);
export const sortByManager = groups => [...groups].sort((a, b) => HEADING_ORDER.indexOf(headingKey(a)) - HEADING_ORDER.indexOf(headingKey(b)));
export const managerCount = groups => new Set((groups || []).map(headingKey)).size;
export const headingBefore = (groups, at, all = groups) => (managerCount(all) >= 2 && (at === 0 || headingKey(groups[at - 1]) !== headingKey(groups[at])) ? MANAGER_HEADINGS[headingKey(groups[at])] : null);
export const managerCaption = manager => (manager ? `${MANAGER_LABELS[manager]} · ${MANAGER_NOTES[manager]}` : '');
export const webUiText = container => { const value = container?.nasApp?.webUi; return typeof value === 'string' && value ? value.slice(0, 200) : ''; };

export const TRUENAS_OLD = /^TrueNAS apps before 24\.10 run on Kubernetes/;
export const discoveryErrorTitle = message => (TRUENAS_OLD.test(String(message ?? '')) ? 'This TrueNAS version is not supported' : 'Containers could not be found');

export const CHECK_ORDER = Object.freeze(['nas-version', 'identity', 'runtime', 'staging', 'hard-links', 'docker', 'key-persistence']);
export function sortChecks(checks) {
  const rank = id => { const at = CHECK_ORDER.indexOf(id); return at < 0 ? CHECK_ORDER.length : at; };
  return [...(checks || [])].filter(check => check && ['ok', 'warn', 'fail'].includes(check.status) && typeof check.message === 'string').sort((a, b) => rank(a.id) - rank(b.id));
}
export function runtimeTitle(result) {
  if (result?.helperRuntime === 'container') return 'Helper runtime: Container (no Python on host)';
  if (result?.helperRuntime === 'host') return 'Helper runtime: Python on the server';
  return 'Helper runtime';
}
export const identityText = identity => (identity === 'sudo' ? 'Connected as a user with passwordless sudo' : identity === 'root' ? 'Connected as root' : '');
