import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { LINUX_SCENARIO_ORDER, LINUX_SHARDS, BROWSER_SHARDS, BROWSER_NOT_IN_CI, shardNumbers, allScenarios, shardOf, mergeLinuxShardEvidence } from '../scripts/ci-shards.js';

const read = async path => (await readFile(new URL(`../${path}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const counts = list => list.reduce((map, id) => map.set(id, (map.get(id) || 0) + 1), new Map());

test('every Linux integration scenario is in exactly one shard, in the full run order', () => {
  assert.equal(new Set(LINUX_SCENARIO_ORDER).size, LINUX_SCENARIO_ORDER.length, 'no scenario is listed twice');
  assert.deepEqual(shardNumbers(LINUX_SHARDS), [1, 2, 3, 4, 5]);
  const all = allScenarios(LINUX_SHARDS);
  for (const [id, n] of counts(all)) assert.equal(n, 1, `${id} is in ${n} shards`);
  assert.deepEqual([...all].sort(), [...LINUX_SCENARIO_ORDER].sort(), 'the shards together hold exactly the scenarios of the full run');
  for (const shard of shardNumbers(LINUX_SHARDS)) {
    assert.ok(LINUX_SHARDS[shard].length > 0, `shard ${shard} runs something`);
    assert.deepEqual(LINUX_SHARDS[shard], LINUX_SCENARIO_ORDER.filter(id => LINUX_SHARDS[shard].includes(id)), `shard ${shard} lists its scenarios in the full run order`);
  }
  const shardWith = id => shardNumbers(LINUX_SHARDS).find(shard => LINUX_SHARDS[shard].includes(id));
  assert.equal(LINUX_SCENARIO_ORDER.at(-1), 'self-heal', 'self-heal (Docker daemon restart) runs last');
  assert.equal(LINUX_SHARDS[shardWith('self-heal')].at(-1), 'self-heal');
  assert.equal(LINUX_SHARDS[shardWith('capture-failures')].at(-1) === 'capture-failures' || LINUX_SHARDS[shardWith('capture-failures')].at(-1) === 'self-heal', true, 'nothing but self-heal follows the capture failure cases');
  assert.equal(shardWith('milestones'), shardWith('online-dumps'), 'online dumps reuse the database images the milestones pulled');
  assert.throws(() => shardOf(LINUX_SHARDS, '6'), /Unknown CI shard/);
  assert.throws(() => shardOf(LINUX_SHARDS, '1; rm'), /Unknown CI shard/);
  assert.deepEqual(shardOf(LINUX_SHARDS, '2'), LINUX_SHARDS[2]);
});

test('integration-linux.js runs every scenario through its table, and nothing outside it after the shared core', async () => {
  const text = await read('scripts/integration-linux.js');
  const start = text.indexOf('\n  const scenarios={\n'), end = text.indexOf('\n  };\n', start);
  assert.ok(start > 0 && end > start, 'the scenario table exists');
  const table = text.slice(start + '\n  const scenarios={\n'.length, end), ids = [];
  for (const line of table.split('\n')) {
    const entry = line.match(/^ {4}'([a-z0-9-]+)':async\(\)=>\{$/);
    if (entry) { ids.push(entry[1]); continue; }
    assert.ok(/^ {4}\},$/.test(line) || /^ {4}\/\/ /.test(line) || /^ {6}\S/.test(line), `unexpected line in the scenario table: ${line.slice(0, 80)}`);
  }
  assert.deepEqual(ids, [...LINUX_SCENARIO_ORDER], 'the table lists exactly LINUX_SCENARIO_ORDER, in that order');
  const onlyStart = text.indexOf('\n  if (only) {\n'), onlyEnd = text.indexOf('\n  } else {\n', onlyStart);
  assert.ok(onlyStart > 0 && onlyEnd > onlyStart && onlyEnd < start, 'the INTEGRATION_ONLY branch comes before the table');
  const rest = text.slice(0, onlyStart) + text.slice(onlyEnd, start) + text.slice(end);
  assert.doesNotMatch(rest, /await run[A-Z]\w*\(/, 'every scenario call sits inside the scenario table');
  assert.deepEqual([...rest.matchAll(/import\('\.\/(integration-[\w-]+)\.js'\)/g)].map(match => match[1]), ['integration-zip'], 'the shared core imports only the ZIP helper');
  const modules = (await readdir(new URL('../scripts/', import.meta.url))).filter(name => /^integration-[\w-]+\.js$/.test(name)).map(name => name.slice(0, -3));
  for (const name of modules) {
    if (['integration-linux', 'integration-zip', 'integration-env-live'].includes(name)) continue;
    assert.ok(text.includes(`import('./${name}.js')`), `${name}.js is run by integration-linux.js`);
  }
  assert.match(text, /const selected=shard\?shardOf\(LINUX_SHARDS,shard\):LINUX_SCENARIO_ORDER;/);
  assert.match(text, /if \(shard\) evidence\.shardResult = 'passed';/);
  assert.match(text, /evidence\.status = only \|\| shard \? 'partial' :/);
});

test('a manual run can take the mount choices alone, fails when a share cannot run, and is never full evidence', async () => {
  const linux = await read('scripts/integration-linux.js'), only = linux.slice(linux.indexOf('\n  if (only) {\n'), linux.indexOf('\n  } else {\n', linux.indexOf('\n  if (only) {\n')));
  const allowed = only.match(/if \(!\[([^\]]+)\]\.includes\(only\)\) throw new Error\(`([^`]+)`\)/), names = allowed[1].split(',').map(name => name.replace(/'/g, ''));
  assert.deepEqual(names, ['self-heal', 'launch', 'mongo', 'dumps', 'maintenance', 'mount-choices', 'safe-edit']);
  for (const name of names) assert.ok(allowed[2].includes(`"${name}"`), `the refusal names ${name}`);
  for (const name of names.filter(name => name !== 'self-heal')) assert.ok(only.includes(`only === '${name}'`), `${name} has its own branch`);
  const branch = only.slice(only.indexOf("only === 'mount-choices'"), only.indexOf("only === 'launch'"));
  assert.ok(branch.indexOf("'docknest-fixture:local'") > 0 && branch.indexOf("'docknest-fixture:local'") < branch.indexOf('await runMountChoicesScenario('), 'the app image is built before the scenario');
  const safeEdit = only.slice(only.indexOf("only === 'safe-edit'"), only.indexOf("only === 'mongo'")), order = ["'build'", "'site-b'", 'await runSafeEditScenario('].map(part => safeEdit.indexOf(part));
  assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], 'a container keeps the app image when Safe Edit prunes the unused images');
  assert.match(linux, /if \(only\) evidence\.onlyResult = 'passed';/);
  const scenario = await read('scripts/integration-mount-choices.js');
  assert.match(scenario, /const reason = await kernelLacks\([^\n]+\);\n {2}if \(reason\) throw new Error\(reason\);/, 'a missing kernel module fails the scenario');
  assert.doesNotMatch(scenario, /evidence\.partial|NOT RUN|apk add/);
  for (const name of ['nfs-utils', 'cifs-utils', 'samba', 'e2fsprogs', 'xfsprogs', 'losetup']) assert.match(await read('tests/integration/Dockerfile'), new RegExp(`\\b${name}\\b`), `${name} is in the host image`);
  const single = shardRun(1, { only: 'mount-choices', onlyResult: 'passed' });
  assert.throws(() => merge([single, shardRun(2)]), /single-scenario run/);
  const { betaGate } = await import('../src/beta-gate.js');
  assert.ok(betaGate(single, { release: SHA }).blockers.includes('Passing versioned Linux evidence is required'));
  const ci = await read('.github/workflows/ci.yml'), input = ci.slice(ci.indexOf('\n      only:\n'), ci.indexOf('\nconcurrency:'));
  for (const name of ['mount-choices', 'safe-edit']) assert.ok(input.includes(name), `the input names ${name}`);
  const check = ci.match(/- name: Single-scenario evidence\n[^]*?node -e "([^\n]+)"\n/)[1];
  assert.ok(check.includes("run.release!==process.env.GITHUB_SHA||run.only!==process.env.ONLY||run.onlyResult!=='passed'"), 'the evidence step checks the commit, the scenario and its result');
});

test('the evidence of a manual run is found in both download layouts, and only one matching file passes', async t => {
  const script = (await read('.github/workflows/ci.yml')).match(/- name: Single-scenario evidence\n[^]*?node -e "([^\n]+)"\n/)[1];
  assert.doesNotMatch(script, /["$`\\]/, 'the shell passes the script on unchanged');
  const flat = 'linux-integration.json', folder = 'linux-integration-shard-only/linux-integration.json', good = { release: SHA, only: 'mount-choices', onlyResult: 'passed' };
  const check = files => {
    const cwd = mkdtempSync(join(tmpdir(), 'docknest-evidence-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
    mkdirSync(join(cwd, 'data/qa/shards'), { recursive: true });
    for (const [name, run] of Object.entries(files)) { const file = join(cwd, 'data/qa/shards', name); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(run, null, 2)); }
    const result = spawnSync(process.execPath, ['-e', script], { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, GITHUB_SHA: SHA, ONLY: 'mount-choices' } }), out = join(cwd, 'data/qa/linux-integration.json');
    return { status: result.status, error: result.stderr.trim(), copied: existsSync(out) ? readFileSync(out, 'utf8') : null };
  };
  for (const name of [flat, folder]) {
    assert.deepEqual(check({ [name]: good }), { status: 0, error: '', copied: JSON.stringify(good, null, 2) }, name);
    for (const wrong of [{ release: 'b'.repeat(40) }, { only: 'dumps' }, { onlyResult: 'failed' }, { onlyResult: undefined }]) assert.deepEqual(check({ [name]: { ...good, ...wrong } }), { status: 1, error: 'Single-scenario evidence mismatch', copied: null }, `${name} ${JSON.stringify(wrong)}`);
  }
  assert.deepEqual(check({}), { status: 1, error: 'Expected one evidence file, found 0', copied: null });
  assert.deepEqual(check({ 'linux-integration-shard-1/linux-integration.json': good }), { status: 1, error: 'Expected one evidence file, found 0', copied: null });
  assert.deepEqual(check({ [flat]: good, [folder]: good }), { status: 1, error: 'Expected one evidence file, found 2', copied: null });
});

const BEFORE_SPLIT = ['browser', 'backup-defaults', 'theme', 'design', 'self-backup', 'storage', 'storage-report', 'cleanup', 'mobile', 'reports', 'status-pages', 'map', 'domains', 'hardening', 'keys-safe', 'restore-check', 'backup-coverage', 'connections', 'layout', 'jobs-sqlite', 'login-typing', 'recovery-guide', 'dumps', 'restore-tests', 'auth', 'self-heal', 'safe-edit'];

test('every browser suite the single browser job ran is in exactly one browser shard, and new suites are not left out', async () => {
  assert.deepEqual(shardNumbers(BROWSER_SHARDS), [1, 2, 3, 4]);
  const all = allScenarios(BROWSER_SHARDS);
  for (const [id, n] of counts(all)) assert.equal(n, 1, `test:${id} is in ${n} browser shards`);
  for (const id of BEFORE_SPLIT) assert.ok(all.includes(id), `test:${id} still runs in CI`);
  const scripts = JSON.parse(await read('package.json')).scripts;
  for (const id of all) assert.ok(scripts[`test:${id}`], `test:${id} exists in package.json`);
  const browserSuites = Object.entries(scripts).filter(([name, command]) => name.startsWith('test:') && /scripts\/[\w-]*browser[\w-]*\.js/.test(command)).map(([name]) => name.slice(5));
  for (const id of browserSuites) assert.equal(all.filter(item => item === id).length + BROWSER_NOT_IN_CI.filter(item => item === id).length, 1, `test:${id} is in one browser shard or in BROWSER_NOT_IN_CI`);
  for (const id of BROWSER_NOT_IN_CI) assert.ok(browserSuites.includes(id), `BROWSER_NOT_IN_CI names a real browser suite: ${id}`);
});

test('ci.yml runs the shard maps and keeps the required job names as fail-closed aggregates', async () => {
  const ci = await read('.github/workflows/ci.yml');
  const job = name => { const at = ci.indexOf(`\n  ${name}:\n`); assert.ok(at >= 0, name); const next = ci.slice(at + 1).search(/\n {2}[\w-]+:\n/); return ci.slice(at, next < 0 ? undefined : at + 1 + next); };
  const browserShard = job('browser-shard'), browser = job('browser'), linuxShard = job('linux-integration-shard'), linux = job('linux-integration');
  assert.match(browserShard, /fail-fast: false/);
  assert.match(browserShard, new RegExp(`shard: \\[${shardNumbers(BROWSER_SHARDS).map(n => `'${n}'`).join(', ')}\\]`));
  assert.match(browserShard, /node scripts\/run-browser-shard\.js "\$SHARD"/);
  assert.match(browser, /\n {4}if: always\(\) && github\.event_name != 'workflow_dispatch'\n {4}needs: \[browser-shard\]\n/);
  assert.match(linuxShard, /fail-fast: false/);
  assert.match(linuxShard, new RegExp(`'\\[${shardNumbers(LINUX_SHARDS).map(n => `"${n}"`).join(', ')}\\]'`));
  assert.match(linuxShard, /INTEGRATION_SHARD: \$\{\{ matrix\.shard != 'only' && matrix\.shard \|\| '' \}\}/);
  assert.match(linuxShard, /name: linux-integration-shard-\$\{\{ matrix\.shard \}\}/);
  assert.match(linux, /\n {4}if: always\(\) && \(github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch' \|\| \(github\.event\.pull_request\.draft == false && needs\.changes\.outputs\.integration != 'false'\)\)\n {4}needs: \[changes, linux-integration-shard\]\n/);
  assert.match(linux, /pattern: linux-integration-shard-\*/);
  assert.match(linux, /node scripts\/merge-linux-evidence\.js data\/qa\/shards data\/qa\/linux-integration\.json/);
  assert.match(linux, /name: linux-integration-results\n {10}path: data\/qa\/linux-integration\.json/);
  const changes = job('changes');
  assert.match(changes, /\n {6}integration: \$\{\{ steps\.files\.outputs\.integration \}\}\n/);
  assert.match(changes, /\n {10}integration=true\n/, 'integration runs unless the file check says otherwise');
  assert.match(changes, /files=\$\(git rev-parse -q --verify HEAD\^2 > \/dev\/null && git diff --no-renames --name-only HEAD\^1 HEAD\) \|\| files=\n/, 'only a merge commit is diffed; anything else runs the suites');
  assert.match(changes, /! grep -qE '\^docs\/releases\/' <<< "\$files" && ! grep -qvE '\^\(docs\/\.\+\|tests\/\[\^\/\]\+\\.test\\.js\|\[\^\/\]\+\\.md\)\$' <<< "\$files"; then integration=false; fi\n/);
  for (const name of ['linux-integration-shard', 'mongo-integration']) assert.match(job(name), /\n {4}if: \$\{\{ !cancelled\(\) && \(github\.event_name == 'push' \|\|[^\n]*needs\.changes\.outputs\.integration != 'false'\)\) \}\}\n {4}needs: \[changes\]\n/, name);
  for (const aggregate of [browser, linux]) assert.match(aggregate, /NEEDS: \$\{\{ toJSON\(needs\) \}\}[^]*?job\.result!=='success'[^]*?process\.exit\(1\)/);
});

const SHA = 'a'.repeat(40);
const MAP = { 1: ['one', 'two'], 2: ['three'] }, ORDER = ['one', 'three', 'two'];
function shardRun(shard, overrides = {}) {
  const scenarios = MAP[shard], checks = ['core A', 'core B', ...scenarios.map(id => `${id} check`)];
  return { formatVersion: 2, release: SHA, at: `2026-11-2${shard}T00:00:00.000Z`, fixture: 'fixture', docker: '29.0.0', checks, partial: [], shard, status: 'partial', shardResult: 'passed', coreChecks: 2, scenarios: [...scenarios], scenarioChecks: Object.fromEntries(scenarios.map(id => [id, 1])), ...overrides };
}
const merge = (runs, options = {}) => mergeLinuxShardEvidence(runs, { release: SHA, map: MAP, order: ORDER, ...options });

test('shard evidence merges into one full-run evidence file', () => {
  const merged = merge([shardRun(2, { redis: { status: 'passed' } }), shardRun(1, { milestones: ['M1'], engines: [{ engine: 'postgres' }], partial: ['IPv6 not sent'] })]);
  assert.equal(merged.status, 'passed (partial)');
  assert.equal(merged.release, SHA); assert.equal(merged.formatVersion, 2);
  assert.equal(merged.at, '2026-11-21T00:00:00.000Z', 'the oldest shard time');
  assert.deepEqual(merged.scenarios, ORDER);
  assert.deepEqual(merged.checks, ['core A', 'core B', 'one check', 'three check', 'two check'], 'the core once, then each scenario in the full run order');
  assert.deepEqual(merged.milestones, ['M1']); assert.deepEqual(merged.redis, { status: 'passed' }); assert.deepEqual(merged.engines, [{ engine: 'postgres' }]);
  assert.deepEqual(merged.shards.map(item => item.shard), [1, 2]);
  for (const key of ['shard', 'shardResult', 'coreChecks', 'scenarioChecks', 'only']) assert.ok(!(key in merged), key);
  assert.equal(merge([shardRun(1), shardRun(2)]).status, 'passed');
  assert.equal(merge([shardRun(1, { coreFact: 1 }), shardRun(2, { coreFact: 1 })]).coreFact, 1);
});

test('the evidence merge fails closed', () => {
  assert.throws(() => merge([shardRun(1)]), /Shard 2 evidence is missing/);
  assert.throws(() => merge([]), /No shard evidence/);
  assert.throws(() => merge([shardRun(1), shardRun(1), shardRun(2)]), /appears twice/);
  assert.throws(() => merge([shardRun(1), shardRun(2), { ...shardRun(2), shard: 3 }]), /Unexpected shard/);
  assert.throws(() => merge([shardRun(1), shardRun(2, { release: 'b'.repeat(40) })]), /another commit/);
  assert.throws(() => merge([shardRun(1), shardRun(2)], { release: 'abc' }), /exact 40-character commit/);
  assert.throws(() => merge([shardRun(1), shardRun(2, { status: 'failed', shardResult: undefined, failure: 'x' })]), /Shard 2 did not pass/);
  assert.throws(() => merge([shardRun(1), shardRun(2, { status: 'passed' })]), /Shard 2 did not pass/);
  assert.throws(() => merge([shardRun(1), shardRun(2, { only: 'launch' })]), /single-scenario run/);
  assert.throws(() => merge([shardRun(1), shardRun(2, { formatVersion: 1 })]), /unsupported format/);
  assert.throws(() => merge([shardRun(1, { scenarios: ['one'], scenarioChecks: { one: 1 }, checks: ['core A', 'core B', 'one check'] }), shardRun(2)]), /other scenarios/);
  const twice = { 1: ['one', 'two'], 2: ['two'] };
  const run = (shard, scenarios) => ({ ...shardRun(1), shard, scenarios, scenarioChecks: Object.fromEntries(scenarios.map(id => [id, 1])), checks: ['core A', 'core B', ...scenarios.map(id => id)] });
  assert.throws(() => mergeLinuxShardEvidence([run(1, ['one', 'two']), run(2, ['two'])], { release: SHA, map: twice, order: ['one', 'two'] }), /ran in two shards/);
  assert.throws(() => merge([shardRun(1), shardRun(2)], { order: [...ORDER, 'four'] }), /did not run every scenario/);
  assert.throws(() => merge([shardRun(1), shardRun(2, { checks: ['core A', 'other', 'three check'] })]), /shared core checks differ/);
  assert.throws(() => merge([shardRun(1), shardRun(2, { checks: ['core A', 'core B', 'three check', 'extra'] })]), /do not add up/);
  assert.throws(() => merge([shardRun(1), shardRun(2, { scenarioChecks: {} })]), /check count per scenario/);
  assert.throws(() => merge([shardRun(1), shardRun(2, { docker: '28.0.0' })]), /docker differs/);
  assert.throws(() => merge([shardRun(1, { launch: 'x' }), shardRun(2, { launch: 'y' })]), /launch comes from more than one shard/);
  assert.throws(() => merge([shardRun(1), shardRun(2, { at: 'never' })]), /no time/);
});
