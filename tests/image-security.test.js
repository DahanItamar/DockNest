import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('the app image installs Debian security updates and ships without npm', () => {
  const runtime = read('Dockerfile').split(/^FROM /m).at(-1);
  assert.match(runtime, /apt-get update && apt-get upgrade -y && apt-get install/);
  assert.match(runtime, /rm -rf [^\n]*\/usr\/local\/lib\/node_modules\/npm \/usr\/local\/bin\/npm \/usr\/local\/bin\/npx/);
  assert.match(runtime, /^CMD \["node", "src\/server\.js"\]$/m);
});

test('the helper runtime image takes the fixed musl', () => {
  assert.match(read('helper-runtime/Dockerfile'), /apk upgrade --no-cache musl musl-utils && apk add/);
});
