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

test('local folder help sends users to the ignored override file, never to the tracked compose.yaml', () => {
  const dialog = readFileSync(new URL('../web/storage-drives/DriveFields.jsx', import.meta.url), 'utf8');
  const folder = readFileSync(new URL('../src/storage/folder.js', import.meta.url), 'utf8');
  assert.doesNotMatch(dialog, /compose\.yaml/);
  assert.doesNotMatch(folder, /compose\.yaml/);
  assert.match(dialog, /Add these lines to compose\.override\.yaml in the DockNest folder on the server\. Create the file if it is not there, or merge the lines into it\. Then run docker compose up -d there\./);
  assert.match(dialog, /<span>compose\.override\.yaml<\/span>/);
  assert.match(dialog, /'Copy the compose\.override\.yaml lines'/);
  assert.match(dialog, /aria-label="compose\.override\.yaml lines"/);
  assert.match(folder, /Mount it in compose\.override\.yaml and run docker compose up -d\./);
});
