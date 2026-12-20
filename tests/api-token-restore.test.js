import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const root = await mkdtemp(join(tmpdir(), 'docknest-token-restore-'));
Object.assign(process.env, { DATA_DIR: join(root, 'manager'), MASTER_KEY_FILE: join(root, 'master.key'), NODE_ENV: 'test' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { db } = await import('../src/db.js');
const { seal } = await import('../src/crypto.js');
const { createToken, revokeToken, authenticate } = await import('../src/api-tokens/tokens.js');
const { exportRecoveryKit, restoreRecoveryKit } = await import('../src/recovery-kit.js');
const { migrate, migrations, listSnapshots, revokeAllApiTokens } = await import('../src/migrations.js');
const shell = spawnSync('sh', ['-c', 'exit 0']).status === 0;
const iso = () => new Date().toISOString();
const quiet = () => {};

const owner = randomUUID(), server = randomUUID(), site = randomUUID();
db.prepare("INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,'fixture',?,'[]',1,?,'Owner','admin')").run(owner, 'owner@example.invalid', seal('JBSWY3DPEHPK3PXP'), iso());
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(server, 'Server 1', '192.0.2.10', 22, 'root', seal('fixture-key'), '0'.repeat(64), iso());
db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(site, server, 'Shop', JSON.stringify({ containers: ['shop-web'] }), iso());
const issue = name => createToken({ name, apps: [site], actions: ['backup'], expiresInDays: 30 }, owner);
const open = file => { const copy = new DatabaseSync(file); try { return copy.prepare('SELECT id,revoked_at,revoked_by FROM api_tokens ORDER BY name').all().map(row => ({ ...row })); } finally { copy.close(); } };
const tokenState = file => Object.fromEntries(open(file).map(row => [row.id, row.revoked_at]));

test.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });

test('restoring a recovery kit (Self Backup or emergency kit) revokes every API token in the restored database', async () => {
  const live = issue('kit-live'), earlier = issue('kit-earlier');
  revokeToken(earlier.item.id, owner, Date.parse('2026-01-02T03:04:05.000Z'));
  assert.equal(authenticate('Bearer ' + live.token).ok, true);
  const passphrase = randomBytes(32).toString('base64url'), output = join(root, 'manager.dkit'), target = join(root, 'restored');
  await exportRecoveryKit({ database: db, masterKey: process.env.MASTER_KEY_FILE, output, passphrase, release: 'fixture' });
  const result = await restoreRecoveryKit({ input: output, directory: target, passphrase });
  assert.equal(result.apiTokensRevoked, 1, 'the one working token was revoked');
  const restored = tokenState(join(target, 'state.sqlite'));
  assert.ok(restored[live.item.id], 'the token that worked when the kit was made is revoked after the restore');
  assert.equal(restored[earlier.item.id], '2026-01-02T03:04:05.000Z', 'an already revoked token keeps its own time');
  assert.equal(open(join(target, 'state.sqlite')).find(row => row.id === live.item.id).revoked_by, null);
  assert.equal(await readFile(join(target, 'master.key'), 'utf8'), await readFile(process.env.MASTER_KEY_FILE, 'utf8'), 'the same master key comes back, so only revocation stops the old tokens');
  assert.equal(authenticate('Bearer ' + live.token).ok, true, 'the running install is not touched by a restore elsewhere');
});

test('a recovery kit made before API tokens existed restores without error', async () => {
  const old = new DatabaseSync(':memory:');
  assert.equal(revokeAllApiTokens(old), 0);
  old.close();
});

test('every pre-upgrade snapshot holds only revoked API tokens, so a rollback cannot bring one back', async () => {
  const live = issue('snapshot-live');
  const file = join(root, 'upgrade', 'state.sqlite'), snapshots = join(root, 'upgrade', 'upgrade-snapshots');
  await mkdir(join(root, 'upgrade'), { recursive: true });
  db.prepare('VACUUM INTO ?').run(file);
  const next = [...migrations, { version: migrations.at(-1).version + 1, name: 'fixture-next', compatible: true, up: () => {} }];
  const copy = new DatabaseSync(file);
  let result;
  try { result = migrate(copy, { file, snapshotDir: snapshots, list: next, log: quiet }); } finally { copy.close(); }
  assert.ok(result.snapshot, 'the upgrade took a snapshot');
  assert.deepEqual(listSnapshots(snapshots).map(item => item.path), [result.snapshot]);
  assert.ok(tokenState(result.snapshot)[live.item.id], 'the token is revoked inside the snapshot');
  assert.ok(Object.values(tokenState(result.snapshot)).every(Boolean), 'no working token is left in the snapshot');
  assert.equal(tokenState(file)[live.item.id], null, 'the upgraded database keeps its working tokens');
});

test('the downgrade step of upgrade.sh revokes API tokens in the restored snapshot and in the kept copy', { skip: !shell }, async () => {
  const data = join(root, 'downgrade'), name = 'state-v30-to-v31-20270101T000000000Z.sqlite';
  await mkdir(join(data, 'upgrade-snapshots'), { recursive: true });
  const live = issue('downgrade-live');
  db.prepare('VACUUM INTO ?').run(join(data, 'state.sqlite'));
  db.prepare('VACUUM INTO ?').run(join(data, 'upgrade-snapshots', name));
  const text = (await readFile(new URL('../scripts/upgrade.sh', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  const line = text.split('\n').find(row => row.startsWith('  in_data \'cd /data; keep="upgrade-snapshots/pre-downgrade-$1"'));
  assert.ok(line, 'the restore-snapshot step is found');
  const step = line.replace(/ \\$/, '').replace("in_data 'cd /data;", 'in_data \'cd "$DATA";').replace('mkdir -m 700', process.platform === 'win32' ? 'mkdir' : 'mkdir -m 700');
  const script = `in_data() { script=$1; shift; sh -ec "$script" sh "$@"; }\nSNAPSHOT=${name}\n${step}\n`;
  const run = spawnSync('sh', ['-c', script], { env: { ...process.env, DATA: data.replace(/\\/g, '/') }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /API tokens in both copies are revoked/);
  const kept = spawnSync('sh', ['-c', 'ls upgrade-snapshots | grep pre-downgrade-'], { cwd: data, encoding: 'utf8' }).stdout.trim();
  assert.ok(tokenState(join(data, 'state.sqlite'))[live.item.id], 'the restored snapshot has no working token');
  assert.ok(tokenState(join(data, 'upgrade-snapshots', kept, 'state.sqlite'))[live.item.id], 'the kept newer copy has no working token either');
});
