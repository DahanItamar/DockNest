
export const LINUX_SCENARIO_ORDER = Object.freeze(['restore-check', 'stack-managers', 'helper-runtime', 's3', 'copies', 'storage-limit', 'hardened-restore', 'legacy', 'redis', 'milestones', 'online-dumps', 'move', 'restore-test', 'restore-test-owners', 'keys-safe', 'api-tokens', 'parallel', 'safe-edit', 'incremental', 'emergency', 'runbook', 'cleanup', 'domains', 'launch', 'append-only', 'shared-mounts', 'mount-choices', 'sftp-layouts', 'maintenance', 'capture-failures', 'self-heal']);
export const LINUX_SHARDS = Object.freeze({
  1: ['restore-check', 'stack-managers', 'helper-runtime', 'safe-edit'],
  2: ['s3', 'copies', 'storage-limit', 'hardened-restore', 'legacy', 'restore-test', 'shared-mounts', 'mount-choices'],
  3: ['redis', 'milestones', 'online-dumps', 'restore-test-owners', 'keys-safe', 'api-tokens', 'parallel'],
  4: ['move', 'incremental', 'maintenance'],
  5: ['emergency', 'runbook', 'cleanup', 'domains', 'launch', 'append-only', 'sftp-layouts', 'capture-failures', 'self-heal'],
});

export const BROWSER_SHARDS = Object.freeze({
  1: ['browser', 'design', 'status-pages', 'map', 'hardening', 'self-heal', 'copies', 'nas', 'rebrand', 'zip', 'brand', 'podman', 'map-groups', 'map-fit', 'map-toolbar', 'app-notes'],
  2: ['backup-defaults', 'theme', 'storage', 'reports', 'connections', 'auth', 'safe-edit', 'rtl-names', 'notifications', 'pagination', 'maintenance', 'maintenance-html', 'dashboard', 'site-setup'],
  3: ['self-backup', 'cleanup', 'keys-safe', 'restore-check', 'layout', 'login-typing', 'restore-tests', 'clients-drives', 'updates', 'launch', 'servers', 'api-tokens', 'map-down', 'locked-app', 'mount-choices'],
  4: ['storage-report', 'mobile', 'domains', 'backup-coverage', 'jobs-sqlite', 'recovery-guide', 'dumps', 'recovery', 'calendar', 'a11y', 'incremental', 'performance', 'jobs-lanes', 'large-install', 'map-find'],
});
export const BROWSER_NOT_IN_CI = Object.freeze([]);

export const shardNumbers = map => Object.keys(map).map(Number).sort((a, b) => a - b);
export const allScenarios = map => shardNumbers(map).flatMap(shard => map[shard]);
export function shardOf(map, value) {
  const shard = Number(value);
  if (!/^[1-9]\d*$/.test(String(value)) || !map[shard]) throw new Error(`Unknown CI shard "${String(value).slice(0, 20)}"; expected one of ${shardNumbers(map).join(', ')}`);
  return map[shard];
}

const SHARD_ONLY_KEYS = new Set(['at', 'docker', 'checks', 'partial', 'status', 'shard', 'shardResult', 'scenarios', 'coreChecks', 'scenarioChecks', 'fixture', 'formatVersion', 'release']);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function mergeLinuxShardEvidence(runs, { release, map = LINUX_SHARDS, order = LINUX_SCENARIO_ORDER } = {}) {
  if (!/^[a-f0-9]{40}$/.test(release || '')) throw new Error('Merging needs the exact 40-character commit');
  if (!Array.isArray(runs) || !runs.length) throw new Error('No shard evidence was found');
  const expected = shardNumbers(map), byShard = new Map();
  for (const run of runs) {
    if (!run || typeof run !== 'object') throw new Error('A shard evidence file is not an object');
    if (byShard.has(run.shard)) throw new Error(`Shard ${run.shard} evidence appears twice`);
    if (!expected.includes(run.shard)) throw new Error(`Unexpected shard evidence: ${String(run.shard).slice(0, 20)}`);
    byShard.set(run.shard, run);
  }
  for (const shard of expected) if (!byShard.has(shard)) throw new Error(`Shard ${shard} evidence is missing`);
  const ordered = expected.map(shard => byShard.get(shard)), first = ordered[0];
  const seen = new Set();
  for (const run of ordered) {
    const name = `Shard ${run.shard}`;
    if (run.formatVersion !== 2) throw new Error(`${name} evidence has an unsupported format`);
    if (run.release !== release) throw new Error(`${name} evidence is for another commit`);
    if (run.only !== undefined) throw new Error(`${name} evidence is a single-scenario run`);
    if (run.failure !== undefined || run.status !== 'partial' || run.shardResult !== 'passed') throw new Error(`${name} did not pass`);
    if (!Number.isFinite(Date.parse(run.at))) throw new Error(`${name} evidence has no time`);
    if (!Array.isArray(run.checks) || !Array.isArray(run.partial) || !Array.isArray(run.scenarios)) throw new Error(`${name} evidence is incomplete`);
    if (!same(run.scenarios, map[run.shard])) throw new Error(`${name} ran other scenarios than its map entry`);
    for (const id of run.scenarios) { if (seen.has(id)) throw new Error(`Scenario ${id} ran in two shards`); seen.add(id); }
    if (!Number.isInteger(run.coreChecks) || run.coreChecks < 1 || !same(run.checks.slice(0, run.coreChecks), first.checks.slice(0, first.coreChecks))) throw new Error(`${name} shared core checks differ from shard ${first.shard}`);
    const counts = run.scenarioChecks || {};
    if (!same(Object.keys(counts), run.scenarios) || run.scenarios.some(id => !Number.isInteger(counts[id]) || counts[id] < 0)) throw new Error(`${name} has no check count per scenario`);
    if (run.coreChecks + run.scenarios.reduce((sum, id) => sum + counts[id], 0) !== run.checks.length) throw new Error(`${name} check counts do not add up`);
    for (const key of ['fixture', 'docker']) if (!same(run[key], first[key])) throw new Error(`${name} ${key} differs from shard ${first.shard}`);
  }
  if (seen.size !== order.length || order.some(id => !seen.has(id))) throw new Error('The shards together did not run every scenario');
  const scenarioChecks = new Map();
  for (const run of ordered) { let at = run.coreChecks; for (const id of run.scenarios) { scenarioChecks.set(id, run.checks.slice(at, at + run.scenarioChecks[id])); at += run.scenarioChecks[id]; } }
  const merged = {
    formatVersion: 2, release,
    at: ordered.map(run => run.at).sort()[0],
    fixture: first.fixture, checks: first.checks.slice(0, first.coreChecks), partial: [...new Set(ordered.flatMap(run => run.partial))],
    docker: first.docker,
  };
  const keys = new Set(ordered.flatMap(run => Object.keys(run).filter(key => !SHARD_ONLY_KEYS.has(key))));
  for (const key of keys) {
    const holders = ordered.filter(run => key in run);
    if (holders.length === 1) merged[key] = holders[0][key];
    else if (holders.length === ordered.length && holders.every(run => same(run[key], holders[0][key]))) merged[key] = holders[0][key];
    else throw new Error(`Evidence field ${key} comes from more than one shard`);
  }
  merged.checks.push(...order.flatMap(id => scenarioChecks.get(id)));
  merged.scenarios = [...order];
  merged.shards = ordered.map(run => ({ shard: run.shard, at: run.at, scenarios: run.scenarios }));
  merged.status = merged.partial.length ? 'passed (partial)' : 'passed';
  return merged;
}
