// CI shard maps: the single source of truth for which Linux integration scenarios and which browser suites each parallel
// CI job runs (.github/workflows/ci.yml). tests/ci-shards.test.js proves every scenario in scripts/integration-linux.js
// and every browser suite the browser job ran before the split sits in exactly one shard, so nothing is silently skipped.
// Rebalance by the per-scenario times in the linux-integration-shard logs; keep scenarios that rely on each other in one
// shard. Within a shard the scenarios run in the order scripts/integration-linux.js lists them.

// Linux integration (scripts/integration-linux.js, INTEGRATION_SHARD=1..4). Every shard first runs the whole shared core
// (three nested Docker hosts, SFTP storage, helper unit tests, site-a backup/restore/ZIP, group site, static site).
// Minutes are from a full sequential run; the core adds about 5 minutes to every shard.
// The order of the full run: scripts/integration-linux.js runs its scenarios in this order, and a shard runs its own
// scenarios in this order too.
export const LINUX_SCENARIO_ORDER = Object.freeze(['restore-check', 'stack-managers', 'helper-runtime', 's3', 'copies', 'hardened-restore', 'legacy', 'redis', 'milestones', 'online-dumps', 'move', 'restore-test', 'keys-safe', 'safe-edit', 'incremental', 'emergency', 'runbook', 'cleanup', 'domains', 'launch', 'append-only', 'shared-mounts', 'sftp-layouts', 'capture-failures', 'self-heal']);
export const LINUX_SHARDS = Object.freeze({
  // Minutes per scenario from the 2026-11-29 main run; each shard also builds the ~5 minute shared core.
  // ~17 min: Safe Edit (real health windows, the longest scenario) with the three shortest checks.
  1: ['restore-check', 'stack-managers', 'helper-runtime', 'safe-edit'],
  // ~16 min: restore tests, the short storage/compatibility scenarios and the shared-mount cases (#307).
  2: ['s3', 'copies', 'hardened-restore', 'legacy', 'restore-test', 'shared-mounts'],
  // ~15 min: native engine milestones then online dumps (same database images, pulled once), then keys.
  3: ['redis', 'milestones', 'online-dumps', 'keys-safe'],
  // ~15 min: site moves, then incremental chains.
  4: ['move', 'incremental'],
  // ~17 min: the rest. capture-failures leaves the source server locked for a recovery review and self-heal restarts
  // the Docker daemon, so both stay at the end of their shard, as in the full run.
  5: ['emergency', 'runbook', 'cleanup', 'domains', 'launch', 'append-only', 'sftp-layouts', 'capture-failures', 'self-heal'],
});

// Browser suites (npm run test:<name>, scripts/run-browser-shard.js). They mock the API in the page or start their own
// in-process server, so none depends on another; each shard starts its own `node src/server.js` for the built app.
// Seconds per suite from one sequential run are in the comments.
export const BROWSER_SHARDS = Object.freeze({
  1: ['browser', 'design', 'status-pages', 'map', 'hardening', 'self-heal'],                                   // 13 3 27 121 9 24
  2: ['backup-defaults', 'theme', 'storage', 'reports', 'connections', 'auth', 'safe-edit'],                    // 33 8 8 9 27 23 93
  3: ['self-backup', 'cleanup', 'keys-safe', 'restore-check', 'layout', 'login-typing', 'restore-tests'],       // 8 36 22 30 74 2 24
  4: ['storage-report', 'mobile', 'domains', 'backup-coverage', 'jobs-sqlite', 'recovery-guide', 'dumps'],     // 52 9 51 25 5 23 33
});
// package.json browser scripts that the browser job does not run (manual or dev-server checks; a11y runs in accessibility.yml). A new *-browser.js
// script must be added to a shard above or here, or tests/ci-shards.test.js fails.
export const BROWSER_NOT_IN_CI = Object.freeze(['dashboard', 'servers', 'rebrand', 'pagination', 'maintenance', 'notifications', 'clients-drives', 'copies', 'incremental', 'updates', 'zip', 'launch', 'nas', 'a11y']);

export const shardNumbers = map => Object.keys(map).map(Number).sort((a, b) => a - b);
export const allScenarios = map => shardNumbers(map).flatMap(shard => map[shard]);
export function shardOf(map, value) {
  const shard = Number(value);
  if (!/^[1-9]\d*$/.test(String(value)) || !map[shard]) throw new Error(`Unknown CI shard "${String(value).slice(0, 20)}"; expected one of ${shardNumbers(map).join(', ')}`);
  return map[shard];
}

const SHARD_ONLY_KEYS = new Set(['at', 'docker', 'checks', 'partial', 'status', 'shard', 'shardResult', 'scenarios', 'coreChecks', 'scenarioChecks', 'fixture', 'formatVersion', 'release']);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Merge the per-shard evidence files (data/qa/linux-integration.json from each linux-integration-shard job) into the
// one evidence file a full sequential run writes, for scripts/aggregate-gate.js and scripts/beta-gate.js. Fails closed:
// every shard exactly once, for this commit, passed, with exactly its mapped scenarios and the same shared core.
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
  // Checks in the full run's order: the shared core once, then each scenario's checks where integration-linux.js lists it.
  const scenarioChecks = new Map();
  for (const run of ordered) { let at = run.coreChecks; for (const id of run.scenarios) { scenarioChecks.set(id, run.checks.slice(at, at + run.scenarioChecks[id])); at += run.scenarioChecks[id]; } }
  const merged = {
    formatVersion: 2, release,
    // The oldest shard time: the release gate's age limit counts from the earliest evidence.
    at: ordered.map(run => run.at).sort()[0],
    fixture: first.fixture, checks: first.checks.slice(0, first.coreChecks), partial: [...new Set(ordered.flatMap(run => run.partial))],
    docker: first.docker,
  };
  // Scenario results (engines, milestones, redis, legacyCompatibility, launch, ...): each key from exactly one shard,
  // or the same value from every shard (a field the shared core sets).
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
