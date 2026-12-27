import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('the Access page asks for the system password length the server enforces', async () => {
  const page = read('web/main.jsx');
  for (const name of ['newPassword', 'repeatPassword']) {
    const field = page.match(new RegExp(`<Field [^<>]*name="${name}"[^<>]*/>`))?.[0];
    assert.ok(field, name);
    assert.match(field, /minLength=\{SYSTEM_PASSWORD_MIN\} maxLength=\{SYSTEM_PASSWORD_MAX\}/, field);
  }
  assert.match(page, /help=\{`Use \$\{SYSTEM_PASSWORD_MIN\} to \$\{SYSTEM_PASSWORD_MAX\} characters/);
  const limits = await import('../shared/password-limits.js');
  assert.deepEqual([limits.SYSTEM_PASSWORD_MIN, limits.SYSTEM_PASSWORD_MAX], [12, 128]);
  assert.match(read('src/auth.js'), /newPasswordSchema=z\.string\(\)\.min\(SYSTEM_PASSWORD_MIN,[^\n]*\.max\(SYSTEM_PASSWORD_MAX,/);
});

test('sign-in and current password fields set no length limit, so an existing shorter password still works', () => {
  const page = read('web/main.jsx');
  const fields = page.match(/<(?:Field|PasswordField) (?:(?!\/>|<(?:Password)?Field )[^\n])*\/>/g).filter(field => field.includes('autoComplete="current-password"'));
  assert.equal(fields.length, 4);
  for (const field of fields) assert.doesNotMatch(field, /minLength|maxLength/);
});
