import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the first setup page does not assume where DockNest is installed', () => {
  const page = readFileSync(new URL('../web/admin-setup.jsx', import.meta.url), 'utf8');
  const help = page.match(/name="setupToken"[^\n]*help="([^"]*)"/)?.[1];
  assert.ok(help);
  assert.doesNotMatch(help, /\/opt\//);
  assert.match(help, /data\/setup\.token in the DockNest folder on the server/);
});
