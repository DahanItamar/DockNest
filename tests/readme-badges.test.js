import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BADGE_FOLDER, badges, packageVersion } from '../scripts/readme-badges.js';

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('the README badges match package.json', () => {
  for (const [name, svg] of Object.entries(badges(packageVersion()))) assert.equal(read(`${BADGE_FOLDER}/${name}`), svg, `${name} is out of date: run npm run badges`);
});

test('the README shows its own badges and asks no badge service', () => {
  const readme = read('README.md');
  for (const name of Object.keys(badges(packageVersion()))) assert.ok(readme.includes(`src="${BADGE_FOLDER}/${name}"`), name);
  assert.ok(readme.includes('https://github.com/DahanItamar/DockNest/actions/workflows/ci.yml/badge.svg?branch=main'));
  assert.ok(!readme.includes('img.shields.io'));
});
