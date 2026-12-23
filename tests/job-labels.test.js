import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { KNOWN_STAGES, jobStageLabel, jobTypeLabel } from '../web/job-labels.js';
import { JOB_PHASES } from '../src/site-edits/state.js';
import { STEPS } from '../src/restore-tests/engine.js';

const walk = (directory, extension) => readdirSync(directory).flatMap(name => {
  const path = join(directory, name);
  return statSync(path).isDirectory() ? walk(path, extension) : path.endsWith(extension) ? [path] : [];
});
const written = new Set(['queued', ...JOB_PHASES, ...STEPS]);
const patterns = [
  /stage\s*=\s*'([a-z_]+)'/g,
  /\bstage\(\s*job\.id\s*,\s*'([a-z_]+)'/g,
  /emit\(stage='([a-z_]+)'/g,
  /finishHeal\([^,]+,[^,]+,\s*'([a-z_]+)'/g,
  /INSERT INTO jobs\([^)]*stage[^)]*\)\s*VALUES\((?:[^,]*,){4}'([a-z_]+)'/g,
];
const caseStages = text => [...text.matchAll(/stage\s*=\s*CASE\b([^"`]*)/g)].flatMap(match => [...match[1].matchAll(/\b(?:THEN|ELSE)\s+'([a-z_]+)'/g)].map(inner => inner[1]));
for (const file of [...walk('src', '.js'), ...walk('remote/helper', '.py')]) {
  if (/installs\.js$|install\.py$/.test(file)) continue;
  const text = readFileSync(file, 'utf8');
  for (const pattern of patterns) for (const match of text.matchAll(pattern)) written.add(match[1]);
  for (const stage of caseStages(text)) written.add(stage);
}

test('every stage the backend writes to a job has a plain label', () => {
  assert.ok(written.size >= 20, 'the scan found the stages: ' + [...written].join(', '));
  for (const stage of written) assert.ok(KNOWN_STAGES.includes(stage), stage + ' has no label in web/job-labels.js');
});

test('labels are plain words, never the raw value', () => {
  assert.deepEqual([jobTypeLabel('maintenance'), jobStageLabel('turning_on'), jobStageLabel('turning_off')], ['Maintenance', 'Turning on', 'Turning off']);
  for (const stage of KNOWN_STAGES) assert.doesNotMatch(jobStageLabel(stage), /_/, stage);
  assert.equal(jobStageLabel('source_ready'), 'Copy ready');
  assert.equal(jobStageLabel('some_new_stage'), 'Some new stage');
  assert.equal(jobStageLabel(null), '—');
});

test('job types have plain labels and a job without a type is a Job', () => {
  assert.equal(jobTypeLabel('site-move'), 'Move');
  assert.equal(jobTypeLabel('restore-test'), 'Restore test');
  assert.equal(jobTypeLabel(undefined), 'Job');
});
