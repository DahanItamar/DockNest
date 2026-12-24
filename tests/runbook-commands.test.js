import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { quote, CURL, trustCommand, CHECKED_ENGINES, fetchCommand, storageCheckCommand, installCommands, restoreCommands, checkCommands, revealer } from '../src/runbook/commands.js';
import { renderPdf, commandFits } from '../src/runbook/pdf.js';
import { ENGINE_IDS } from '../shared/database-engines.js';

const shell = spawnSync('sh', ['-c', 'exit 0']).status === 0;
const needsShell = { skip: !shell && 'needs a POSIX shell' };
const args = (script, names) => {
  const result = spawnSync('sh', ['-c', names.map(name => `${name}() { printf '%s\\n' "$@"; }`).join('\n') + '\n' + script], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.split('\n').slice(0, -1);
};
const syntax = script => assert.equal(spawnSync('sh', ['-n', '-c', script], { encoding: 'utf8' }).status, 0, script);
const hidden = revealer({}), shown = revealer({ addresses: true, logins: true });
const sftp = { id: 't', mode: 'sftp', name: 'Home storage', host: '192.0.2.10', port: 2222, username: 'backup', hostKey: 'ab'.repeat(32), auth: 'password', password: "pa ss'w$rd`x\"", root: '/srv/backups' };
const s3 = { id: 't', mode: 's3', name: 'Bucket', endpoint: 'https://s3.example.net', region: 'eu-west-1', bucket: 'family-backups', pathStyle: true, accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret/key+value', root: 'docknest' };
const longPath = `/srv/backups/BACKUP/web-1--${'1'.repeat(36)}/shop--${'2'.repeat(36)}/backup_2026-11-19_03-00-00Z--${'3'.repeat(36)}.tar.gz.enc`;
const backup = (containers, extra = {}) => ({ location: { targetId: 't', path: longPath }, fileName: longPath.split('/').at(-1), containers, chain: null, runtime: null, outside: { required: [], other: [] }, ...extra });
const compose = { folder: 'shop--abc', name: 'Shop', kind: 'compose', composeFiles: ['/srv/shop/compose.yaml', '/srv/shop/compose.prod.yaml'], configFiles: ['/srv/shop/.env'], containers: ['shop-web', 'shop-db'], domains: ['shop.example.com'], services: [{ container: 'shop-db', engine: 'postgres', sqliteFiles: [] }] };
const composeBackup = backup([{ name: 'shop-web', image: 'nginx:1.27', mounts: [{ type: 'bind', destination: '/usr/share/nginx/html' }, { type: 'tmpfs', destination: '/tmp' }] }, { name: 'shop-db', image: 'postgres:16', mounts: [{ type: 'volume', destination: '/var/lib/postgresql/data' }] }]);
const unfold = text => text.replace(/'\\\n'/g, '').replace(/ \\\n {2}/g, ' ');
const all = steps => unfold(steps.map(item => item.command).join('\n'));

test('quote: safe words stay bare, everything else is single-quoted and reads back the same in a shell', needsShell, () => {
  assert.equal(quote('docker'), 'docker');
  assert.equal(quote('/srv/shop/compose.yaml'), '/srv/shop/compose.yaml');
  assert.equal(quote('two words'), "'two words'");
  assert.equal(quote("it's"), "'it'\\''s'");
  assert.equal(quote(''), "''");
  const values = ['plain', 'two words', "it's", '$(rm -rf /)', '`id`', '"double"', 'back\\slash', 'semi;colon && more', 'new\nline', 'חנות של דנה', '*', '~root', '<storage-password>', "'''", '-n'];
  assert.deepEqual(args(`printf '%s\\n' ${values.map(quote).join(' ')}`, []), values.flatMap(value => value.split('\n')));
});

test('a long word is folded into pieces the shell joins back, and no line is wider than the copy box', needsShell, () => {
  const command = fetchCommand(sftp, { path: longPath }, '/root/restore/backup.enc', shown);
  for (const line of command.split('\n')) assert.ok(commandFits(line), line);
  assert.deepEqual(args(command, ['docker']), ['run', '--rm', '--user', '0:0', '-v', '/root/restore:/root/restore', '-w', '/root/restore', '-v', '/root/.ssh:/root/.ssh:ro', CURL, '--fail', '--silent', '--show-error', '--hostpubsha256', Buffer.from(sftp.hostKey, 'hex').toString('base64'), '--user', `backup:${sftp.password}`, '--output', 'backup.enc', `sftp://192.0.2.10:2222${longPath}`]);
});

test('a long Hebrew path is folded by its measured width, fits the box and reads back whole', needsShell, () => {
  const hebrew = '/srv/האתרים-של-המשפחה/חנות-הספרים-של-דנה-ורון-בתל-אביב/הגדרות-השרת-הראשי/compose.yaml';
  const app = { ...compose, composeFiles: [hebrew], configFiles: [] }, steps = restoreCommands({ app, backup: composeBackup, storages: [sftp], reveal: hidden });
  for (const line of steps.flatMap(item => item.command.split('\n'))) assert.ok(commandFits(line), line);
  const check = checkCommands({ app: { ...app, services: [], domains: [] } });
  assert.ok(check.split('\n').length > 1 && check.split('\n').every(commandFits), 'the Hebrew path is folded to fit');
  assert.ok(args(check, ['cd', 'docker']).includes(hebrew), 'the shell reads the whole path back');
  assert.doesNotThrow(() => renderPdf([{ type: 'list', items: steps }], { title: 'Recovery Guide', createdAt: '2026-11-20T10:00:00.000Z' }));
});

test('the PDF never re-wraps a command line: one wider than its box is an error, a login value may wrap', () => {
  const wide = 'x'.repeat(200);
  assert.throws(() => renderPdf([{ type: 'command', text: wide }], { title: 'Recovery Guide', createdAt: '2026-11-20T10:00:00.000Z' }), /wider than its box/);
  assert.doesNotThrow(() => renderPdf([{ type: 'command', text: wide, wrap: true }], { title: 'Recovery Guide', createdAt: '2026-11-20T10:00:00.000Z' }));
});

test('placeholders replace addresses and login details unless they are included', () => {
  const hiddenCommand = fetchCommand(sftp, { path: '/srv/backups/x.enc' }, 'x.enc', hidden);
  assert.ok(hiddenCommand.includes("'<storage-user>:<storage-password>'") && hiddenCommand.includes("'sftp://<storage-address>:<storage-port>/srv/backups/x.enc'"));
  for (const secret of ['192.0.2.10', '2222', 'backup:', 'pa ss']) assert.ok(!hiddenCommand.includes(secret), secret);
  const addressOnly = fetchCommand(sftp, { path: '/srv/backups/x.enc' }, 'x.enc', revealer({ addresses: true }));
  assert.ok(addressOnly.includes('sftp://192.0.2.10:2222/') && addressOnly.includes('<storage-password>'));
  const bucket = fetchCommand(s3, { path: 'docknest/BACKUP/a b.enc' }, 'a.enc', hidden);
  assert.ok(bucket.includes("'<storage-access-key>:<storage-secret-key>'") && bucket.includes("'https://<storage-address>/<storage-bucket>/docknest/BACKUP/a%20b.enc'"));
  assert.ok(!bucket.includes('s3.example.net') && !bucket.includes('family-backups'));
  assert.match(unfold(fetchCommand(s3, { path: 'k' }, 'k', shown)), /--aws-sigv4 aws:amz:eu-west-1:s3 --user AKIAEXAMPLE:secret\/key\+value --output k https:\/\/s3\.example\.net\/family-backups\/k$/);
  assert.match(unfold(fetchCommand({ ...s3, pathStyle: false }, { path: 'k' }, 'k', shown)), /https:\/\/family-backups\.s3\.example\.net\/k$/);
  assert.match(unfold(fetchCommand({ ...sftp, auth: 'key', password: undefined }, { path: '/k' }, '/root/k', shown)), /-v \/root\/storage-key:\/root\/storage-key:ro .* --user backup --key \/root\/storage-key --output k sftp:\/\/192\.0\.2\.10:2222\/k$/);
  assert.ok(unfold(storageCheckCommand(sftp, hidden)).startsWith(`docker run --rm --user 0:0 -v /root/.ssh:/root/.ssh:ro ${CURL} `), 'a listing mounts only the trusted host keys');
  const trust = unfold(trustCommand(sftp, shown));
  assert.match(trust, /^mkdir -p -m 0700 \/root\/\.ssh\ndocker run --rm -v \/root\/\.ssh:\/root\/\.ssh --entrypoint sh 'alpine\/git:2\.47\.2@sha256:[0-9a-f]{64}' -c 'ssh-keyscan /);
  assert.ok(trust.endsWith(`sh 192.0.2.10 2222 ${sftp.hostKey}`), 'the server is checked against the pinned key');
  assert.ok(unfold(trustCommand(sftp, hidden)).endsWith(`sh '<storage-address>' '<storage-port>' ${sftp.hostKey}`));
  assert.equal(trustCommand(s3, shown), null, 'S3 needs no host key');
  assert.match(unfold(fetchCommand({ ...sftp, host: '2001:db8::5' }, { path: '/k' }, 'k', shown)), /'sftp:\/\/\[2001:db8::5\]:2222\/k'$/);
  assert.match(storageCheckCommand(sftp, hidden), /'sftp:\/\/<storage-address>:<storage-port>\/srv\/backups\/BACKUP\/'$/);
  assert.match(storageCheckCommand(s3, shown), /'https:\/\/s3\.example\.net\/family-backups\/\?list-type=2&max-keys=20'$/);
});

test('install: the release tag of this version, the kit opened and put in place, then DockNest started', needsShell, () => {
  const steps = installCommands({ version: '3.0.0', kit: { targetId: 't', path: '/srv/backups/BACKUP/docknest-recovery/docknest_0123456789abcdef_2026-11-19_03-00-00Z--x.dkit' }, storage: sftp, reveal: hidden });
  const text = all(steps);
  assert.match(text, /^git clone --branch v3\.0\.0 https:\/\/github\.com\/DahanItamar\/DockNest\.git$/m);
  assert.match(text, /^docker pull '?curlimages\/curl:8\.11\.1@sha256:[0-9a-f]{64}'?\ndocker tag '?curlimages\/curl:8\.11\.1@sha256:[0-9a-f]{64}'? docknest-curl:8\.11\.1$/m, 'the download tool is pulled by digest');
  assert.match(text, /^node scripts\/recovery-kit\.js restore \/root\/docknest-kit-files\/docknest-recovery\.dkit \/root\/docknest-kit \/root\/docknest-kit-files\/recovery\.passphrase$/m);
  assert.match(text, /^docker compose --profile https up -d --build$/m);
  assert.ok(steps.every(item => /^[A-Z]/.test(item.text) && item.text.endsWith('.')), 'each step is a sentence');
  assert.ok(!text.includes('passphrase=') && !/recovery\.passphrase [^\n]*[A-Za-z0-9]{24}/.test(text), 'the recovery passphrase is never in a command');
  syntax(text);
  const split = all(installCommands({ version: '3.0.0', kit: { targetId: 't', path: '/srv/backups/BACKUP/docknest-recovery/k.dkit' }, storage: sftp, reveal: hidden, emergency: { kit: { targetId: 't', path: '/srv/backups/BACKUP/docknest-recovery/emergency/emergency_0123456789abcdef_x--y.dkem' } } }));
  syntax(split);
  assert.match(split, /-v \/root\/docknest-kit-files\/emergency:\/root\/docknest-kit-files\/emergency -w \/root\/docknest-kit-files\/emergency .* --output emergency-open\.js 'sftp:\/\/<storage-address>:<storage-port>\/srv\/backups\/BACKUP\/docknest-recovery\/emergency\/emergency-open\.js'/);
  assert.match(split, /^node emergency-open\.js open \. \/root\/docknest-kit-files\/opened$/m);
  assert.match(split, /recovery-kit\.js restore \/root\/docknest-kit-files\/opened\/docknest-recovery\.dkit \/root\/docknest-kit \/root\/docknest-kit-files\/opened\/recovery-passphrase\.txt$/m);
  assert.ok(!split.includes('nano /root/docknest-kit-files/recovery.passphrase'), 'with the split, the tool gives the passphrase file');
  assert.deepEqual(installCommands({ version: '3.0.0', kit: null, storage: null, reveal: hidden }).map(item => item.text).slice(-1), ['Start DockNest. It gets its HTTPS certificate by itself. If you run your own HTTPS reverse proxy, leave out --profile https.']);
});

test('restore a Compose project: download, decrypt, images, data folders, Compose files, then up', needsShell, () => {
  const steps = restoreCommands({ app: compose, backup: composeBackup, storages: [sftp], reveal: hidden }), text = all(steps);
  syntax(text);
  assert.deepEqual(steps.map(item => item.text), [
    "Check the storage server's key against the one DockNest pinned. Nothing is sent before it matches.",
    'Make a private folder for this app and download its backup from Home storage into it.',
    'Decrypt the backup with the recovery kit and unpack it.',
    'Load the saved container images.',
    'Put each data folder and Docker volume back. Files already there are kept.',
    'Put the Compose files back. Each one goes where the backup recorded it. Files already there are kept.',
    'Start the app with its Compose file. If a Compose file sets pull_policy: always, remove that setting first, so that the saved image is used.',
  ]);
  assert.match(text, /^node \/root\/docknest-kit\/recovery\/decrypt-backup\.js backup_[^ ]+\.tar\.gz\.enc \/root\/docknest-kit\/master\.key payload\.tar\.gz$/m);
  assert.match(text, /^docker load -i package\/images\.tar$/m);
  assert.match(text, /^src="\$\(field containers 0 Mounts 0 Source\)"$/m);
  assert.match(text, /^volume="\$\(field containers 1 Mounts 0 Name\)"\ndocker volume create "\$volume"\ndst="\$\(docker volume inspect -f '\{\{\.Mountpoint\}\}' "\$volume"\)"$/m, 'a named volume is created here and filled through its own folder');
  assert.match(text, /-xpf package\/mount-1-0\.tar --strip-components=1 -C "\$dst" && owner package\/mount-1-0\.tar "\$dst"$/m, "the volume folder takes the archive's owner and mode");
  assert.ok(!text.includes('/var/lib/docker'), 'no Docker data folder is assumed');
  assert.ok(!text.includes('containers 1 Mounts 0 Source'), "the old server's volume path is never used");
  assert.ok(!text.includes('mount-0-1.tar'), 'a temporary memory folder has no archive');
  assert.match(text, /^docker tag "\$\(field snapshotImages 1\)" postgres:16 &&$/m);
  assert.match(text, /^compose up -d$/m);
  assert.ok(!text.includes('/srv/shop'), 'no file list of today is paired with the backup');
  const outside = extra => restoreCommands({ app: compose, backup: { ...composeBackup, ...extra, outside: { required: ['/srv/shop/media', '/srv/shop/mail'], other: [] } }, storages: [sftp], reveal: hidden }).map(item => item.text);
  const dumped = outside({ dumps: ['shop-db'] });
  assert.ok(dumped.findIndex(item => item.startsWith('Put these folders back yourself')) < dumped.findIndex(item => item.includes('as an online dump')), 'named before the first step that starts anything');
  for (const texts of [outside({}), outside({ chain: [composeBackup.location, composeBackup.location] })]) assert.deepEqual([texts.at(-2), texts.at(-1).split('.')[0]], ['Put these folders back yourself. The app needs them, and this backup does not hold them: /srv/shop/media, /srv/shop/mail. Do not start the app before they are there.', 'Start the app with its Compose file']);
  const shared = restoreCommands({ app: compose, backup: backup([{ name: 'a', image: 'app:1', mounts: [] }, { name: 'b', image: 'app:1', mounts: [] }]), storages: [sftp], reveal: hidden });
  assert.match(all(shared), /^docker tag "\$\(field containers 1 Image\)" app:1 &&$/m, 'two containers of one image keep the original image');
  const pinned = restoreCommands({ app: compose, backup: backup([{ name: 'a', image: `app:1@sha256:${'a'.repeat(64)}`, mounts: [] }, { name: 'b', image: `sha256:${'b'.repeat(64)}`, mounts: [] }]), storages: [sftp], reveal: hidden });
  assert.doesNotMatch(all(pinned), /docker tag/, 'a digest cannot be a tag');
});

test('folders left out by choice: external storage is put back by hand, temporary folders are made empty and nothing is unpacked for either', needsShell, () => {
  const folder = { type: 'folder', uid: 1000, gid: 1000, mode: 0o750 }, films = '/var/lib/docker/volumes/films/_data', scratch = '/var/lib/docker/volumes/scratch/_data';
  const left = backup([{ name: 'player', image: 'player:1', mounts: [{ type: 'bind', destination: '/config' }, { type: 'bind', destination: '/media', leftOut: 'external' }, { type: 'bind', destination: '/cache', leftOut: 'temporary' }, { type: 'volume', destination: '/films', leftOut: 'external' }, { type: 'volume', destination: '/scratch', leftOut: 'temporary' }] }],
    { outside: { required: ['/mnt/media library', films], other: [], temporary: [{ path: '/srv/player/my cache', folder }, { path: '/srv/player/state.txt', folder: { ...folder, type: 'file', mode: 0o600 } }, { path: scratch, volume: 'scratch', folder }], volumes: [{ path: films, volume: 'films' }] } });
  const steps = restoreCommands({ app: { ...compose, kind: 'container', composeFiles: [], configFiles: [], name: 'Player' }, backup: left, storages: [sftp], reveal: hidden }), texts = steps.map(item => item.text), text = all(steps);
  for (const item of steps) if (item.command) syntax(unfold(item.command));
  assert.match(text, /mount-0-0\.tar/); assert.doesNotMatch(text, /mount-0-[1-4]\.tar/);
  assert.ok(texts.includes(`Put these folders back yourself. The app needs them, and this backup does not hold them: /mnt/media library, ${films}. Do not start the app before they are there. ${films} is the content of the Docker volume films: create the volume and put its content back.`));
  assert.ok(texts.some(item => item.startsWith('Make the folders for temporary data. This backup does not hold what was in them')));
  assert.match(text, /^test -e '\/srv\/player\/my cache' \|\| install -d -o 1000 -g 1000 -m 0750 '\/srv\/player\/my cache'$/m);
  assert.match(text, /^test -e \/srv\/player\/state\.txt \|\| install -o 1000 -g 1000 -m 0600 \/dev\/null \/srv\/player\/state\.txt$/m);
  assert.match(text, /^docker volume inspect "\$volume" > \/dev\/null 2>&1 \|\| \{ docker volume create "\$volume" && install -d -o 1000 -g 1000 -m 0750 "\$\(docker volume inspect -f '\{\{\.Mountpoint\}\}' "\$volume"\)"; \}$/m);
  assert.match(text, /docker volume inspect "\$\(field containers 0 Mounts 3 Name\)" > \/dev\/null && docker create --name player/, 'Docker never makes an empty volume where external storage belongs');
});

test('restore a single container from its snapshot, with its bind and volume mounts', needsShell, () => {
  const app = { ...compose, kind: 'container', composeFiles: [], configFiles: [], name: "Dana's app" };
  const text = all(restoreCommands({ app, backup: backup([{ name: 'dana-app', image: 'ghost:5', mounts: [{ type: 'bind', destination: '/var/lib/ghost/content' }, { type: 'volume', destination: '/data' }] }]), storages: [s3], reveal: hidden }));
  syntax(text);
  assert.match(text, /^docker create --name dana-app --restart unless-stopped --mount "type=bind/m);
  assert.ok(text.includes('"type=bind,src=$(field containers 0 Mounts 0 Source),dst=/var/lib/ghost/content"'));
  assert.ok(text.includes('"type=volume,src=$(field containers 0 Mounts 1 Name),dst=/data"'));
  assert.match(text, /"\$\(field snapshotImages 0\)"$/m);
  assert.match(text, /^docker start dana-app$/m);
  assert.ok(text.includes('<storage-secret-key>'));
});

const bash = spawnSync('bash', ['-c', 'exit 0']).status === 0;
test('a mount path with "!" survives history expansion when pasted into an interactive bash', { skip: !bash && 'needs bash' }, () => {
  const destination = '/data/a!b "q" $x `y` \\z';
  const text = all(restoreCommands({ app: { ...compose, kind: 'container', composeFiles: [], configFiles: [] }, backup: backup([{ name: 'app', image: 'app:1', mounts: [{ type: 'bind', destination }] }]), storages: [s3], reveal: hidden }));
  const lines = text.split('\n'), start = lines.findIndex(item => item.startsWith('docker create '));
  let end = start;
  while (lines[end].endsWith('\\')) end++;
  const line = lines.slice(start, end + 1).join('\n');
  const result = spawnSync('bash', ['-c', `set -o history -o histexpand\nfield() { printf '%s' "$*"; }\ndocker() { printf '%s\\n' "$@"; }\n${line}`], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.ok(result.stdout.split('\n').includes(`type=bind,src=containers 0 Mounts 0 Source,dst=${destination}`), result.stdout);
});

test('restore a static website: files and nginx settings back, then nginx reloaded', needsShell, () => {
  const app = { folder: 'docs--x', name: 'Docs', kind: 'static', documentRoot: '/var/www/docs site', configFiles: ['/etc/nginx/sites-enabled/docs'], composeFiles: [], domains: ['docs.example.com'] };
  const text = all(restoreCommands({ app, backup: backup([]), storages: [sftp], reveal: hidden }));
  syntax(text);
  assert.ok(!/docker (load|compose|create)/.test(text), 'a static website needs no containers');
  assert.match(text, /^root="\$\(field documentRoot\)"\nmkdir -p "\$\(dirname "\$root"\)" && tar --xattrs --acls --numeric-owner --skip-old-files -xpf package\/static-files\.tar -C "\$\(dirname "\$root"\)"$/m);
  assert.match(text, /^nginx -t\nsystemctl reload nginx$/m);
  assert.match(unfold(checkCommands({ app })), /^nginx -t\ncurl .*https:\/\/docs\.example\.com\/$/m);
});

test('restore an incremental chain: every package downloaded, then decrypt-backup --chain and restore-chain', needsShell, () => {
  const chain = [{ targetId: 't', path: '/srv/backups/BACKUP/s/backup_1--full.tar.gz.enc' }, { targetId: 't', path: '/srv/backups/BACKUP/s/backup_2--inc.tar.gz.enc' }];
  const text = all(restoreCommands({ app: compose, backup: { ...composeBackup, location: chain[1], fileName: 'backup_2--inc.tar.gz.enc', chain }, storages: [sftp], reveal: hidden }));
  syntax(text);
  assert.equal(text.match(/^docker run --rm --user 0:0 /gm).length, 2);
  const start = extra => restoreCommands({ app: { ...compose, ...extra }, backup: { ...composeBackup, location: chain[1], fileName: 'backup_2--inc.tar.gz.enc', chain }, storages: [sftp], reveal: hidden }).at(-1).text, placing = / First put every rebuilt folder in place\. [^:]+: a folder goes to its Source, and the content of a volume goes into a Docker volume with its Name\./;
  assert.equal(start({}).match(placing)?.[0], start({ kind: 'container', composeFiles: [] }).match(placing)?.[0]);
  assert.match(start({}), placing);
  assert.match(text, /decrypt-backup\.js --chain backup_2--inc\.tar\.gz\.enc/);
  assert.match(text, /^python3 \/root\/docknest-kit\/recovery\/helper\.py restore-chain chain files$/m);
  assert.match(text, /^docker tag "\$\(field snapshotImages 0\)" nginx:1\.27 &&\ndocker tag "\$\(field snapshotImages 1\)" postgres:16 &&\ncompose up -d$/m, 'the images load without a name, so compose would pull them');
  assert.ok(text.lastIndexOf('open("files/packages/unpacked/manifest.json")') < text.indexOf('docker tag') && !text.includes('open("package/manifest.json")'));
});

test('checks for each database engine, SQLite files, containers and domains', needsShell, () => {
  assert.deepEqual([...CHECKED_ENGINES].sort(), [...ENGINE_IDS, 'sqlite'].sort(), 'every database engine DockNest knows has a check');
  const services = [{ container: 'pg', engine: 'postgres' }, { container: 'my', engine: 'mysql' }, { container: 'maria', engine: 'mariadb' }, { container: 'cache', engine: 'redis' }, { container: 'docs-db', engine: 'mongo' }, { container: 'web', engine: 'generic', sqliteFiles: ['/data/app.sqlite'] }, { container: 'other', engine: 'auto' }];
  const lines = unfold(checkCommands({ app: { ...compose, services } })).split('\n');
  syntax(lines.join('\n'));
  for (const expected of ['docker exec pg pg_isready', 'docker exec my mysqladmin ping', 'docker exec maria mariadb-admin ping', 'docker exec cache redis-cli ping', "docker exec docs-db mongosh --quiet --eval 'db.runCommand({ ping: 1 }).ok'"]) assert.ok(lines.includes(expected), expected);
  assert.ok(lines.some(line => line.startsWith('docker cp web:/data/app.sqlite /root/docknest-restore/shop--abc/check-app.sqlite && python3 -c')));
  assert.ok(lines.includes("curl --fail --silent --show-error --output /dev/null --write-out '%{http_code}\\n' https://shop.example.com/"));
  assert.ok(!lines.some(line => line.includes('other')), 'no check is guessed for an engine DockNest did not choose');
  assert.deepEqual(checkCommands({ app: { kind: 'container', containers: ['solo'], services: [], domains: [] } }), "docker ps --filter 'name=^solo$'");
  const sqlite = args(unfold(checkCommands({ app: { kind: 'container', folder: 'f', containers: [], services: [{ container: 'w', engine: 'generic', sqliteFiles: ['/d/x.db'] }], domains: [] } })).replace(' && ', '\n'), ['docker', 'python3']);
  assert.deepEqual(sqlite.slice(0, 3), ['cp', 'w:/d/x.db', '/root/docknest-restore/f/check-x.db']);
});

test('a local folder is mounted and copied from, a cloud drive is reached through a named rclone remote, never as SFTP', needsShell, () => {
  const folder = { id: 'f0f0f0f0-1111', mode: 'folder', name: 'USB disk', folder: '/backups/usb', root: '/docknest' };
  const drive = { id: 'd1d1d1d1-2222', mode: 'rclone', name: 'Team drive', backend: 'drive', root: '/docknest' };
  const smb = { id: 'e2e2e2e2-3333', mode: 'rclone', name: 'Office share', backend: 'smb', share: 'family backups', root: '/' };
  const path = '/docknest/BACKUP/web-1--a/shop--b/backup_2026-11-19_03-00-00Z--c.tar.gz.enc';
  assert.deepEqual(args(fetchCommand(folder, { path }, '/root/r/x.enc', shown), ['cp']), [`/mnt/docknest-f0f0f0f0${path}`, '/root/r/x.enc']);
  assert.deepEqual(args(fetchCommand(drive, { path }, '/root/r/x.enc', shown), ['rclone']), ['copyto', `docknest-d1d1d1d1:${path.slice(1)}`, '/root/r/x.enc']);
  assert.deepEqual(args(fetchCommand(smb, { path: '/BACKUP/x.enc' }, '/root/r/x.enc', hidden), ['rclone']), ['copyto', 'docknest-e2e2e2e2:<storage-share>/BACKUP/x.enc', '/root/r/x.enc']);
  assert.deepEqual(args(fetchCommand(smb, { path: '/BACKUP/x.enc' }, '/root/r/x.enc', revealer({ addresses: true })), ['rclone']), ['copyto', 'docknest-e2e2e2e2:family backups/BACKUP/x.enc', '/root/r/x.enc']);
  assert.equal(storageCheckCommand(folder, hidden), 'ls -l /mnt/docknest-f0f0f0f0/docknest/BACKUP/');
  assert.equal(storageCheckCommand(drive, hidden), 'rclone lsf docknest-d1d1d1d1:docknest/BACKUP/');
  assert.throws(() => fetchCommand({ id: 'x', mode: 'tape' }, { path }, '/root/x', hidden), /Unknown storage kind/);
  const chain = [{ targetId: folder.id, path: '/docknest/BACKUP/s/backup_1--full.tar.gz.enc' }, { targetId: drive.id, path: '/docknest/BACKUP/s/backup_2--inc.tar.gz.enc' }, { targetId: drive.id, path: '/docknest/BACKUP/s/backup_3--inc.tar.gz.enc' }];
  const steps = restoreCommands({ app: compose, backup: { ...composeBackup, location: chain[2], fileName: 'backup_3--inc.tar.gz.enc', chain }, storages: [sftp, folder, drive], reveal: hidden }), text = all(steps);
  syntax(text);
  for (const line of steps.flatMap(item => item.command.split('\n'))) assert.ok(commandFits(line), line);
  assert.deepEqual(steps.slice(0, 6).map(item => item.text.split('.')[0]), ['Connect the disk or network share behind the local folder USB disk to this server', 'Check that it is the right disk', 'Install rclone 1', 'Connect rclone to Team drive (Google Drive)', 'Check that rclone reaches Team drive', 'Make a private folder for this app and download its backup into it']);
  assert.equal(steps[5].text, 'Make a private folder for this app and download its backup into it. Its files are on more than one storage: USB disk holds backup_1--full.tar.gz.enc; Team drive holds backup_2--inc.tar.gz.enc, backup_3--inc.tar.gz.enc.');
  assert.match(steps[0].text, /Mount it read-only, so the folder DockNest used is at \/mnt\/docknest-f0f0f0f0 /);
  assert.match(text, /^mount -o ro '<disk-or-share>' \/mnt\/docknest-f0f0f0f0$/m);
  assert.match(steps[0].text, /For a network share, add its type: -t nfs for an NFS share \(server:\/folder\), or -t cifs for an SMB share \(\/\/server\/share\) with -o ro,username=<storage-user>, and it asks for the password\.$/);
  assert.ok(!/password=/.test(steps[0].text + text), 'no password goes on the mount line');
  assert.match(steps[3].text, /^Connect rclone to Team drive \(Google Drive\)\. .*name it docknest-d1d1d1d1\. .*This guide holds no login for it\. .*read-only access to all files \(drive\.readonly\)\. .*Answer No when it asks about a Shared Drive\./);
  assert.match(text, /^cp \/mnt\/docknest-f0f0f0f0\/docknest\/BACKUP\/s\/backup_1--full\.tar\.gz\.enc \/root\/docknest-restore\/shop--abc\/backup_1--full\.tar\.gz\.enc$/m);
  assert.equal(text.match(/^rclone copyto /gm).length, 2);
  assert.match(text, /^test -n "\$arch" && echo "\$sum  \/root\/rclone-download\/rclone\.zip" \| sha256sum -c - && python3 -m zipfile -e /m, 'rclone is installed only after its checksum matches');
  assert.ok(!text.includes('--hostpubsha256') && !text.includes('sftp://'));
  assert.equal(restoreCommands({ app: compose, backup: { ...composeBackup, location: chain[0], chain: null }, storages: [folder], reveal: hidden })[2].text, 'Make a private folder for this app and copy its backup from USB disk into it.');
  assert.throws(() => restoreCommands({ app: compose, backup: composeBackup, storages: [folder], reveal: hidden }), /does not know/);
  const kit = all(installCommands({ version: '3.0.0', kit: { targetId: folder.id, path: '/docknest/BACKUP/docknest-recovery/k.dkit' }, storage: folder, reveal: hidden }));
  syntax(kit);
  assert.match(kit, /^cp \/mnt\/docknest-f0f0f0f0\/docknest\/BACKUP\/docknest-recovery\/k\.dkit \/root\/docknest-kit-files\/docknest-recovery\.dkit$/m);
  const emergency = all(installCommands({ version: '3.0.0', kit: { targetId: drive.id, path: '/docknest/BACKUP/docknest-recovery/k.dkit' }, storage: drive, reveal: hidden, emergency: { kit: { targetId: drive.id, path: '/docknest/BACKUP/docknest-recovery/emergency/e.dkem' } } }));
  syntax(emergency);
  assert.match(emergency, /^rclone copyto docknest-d1d1d1d1:docknest\/BACKUP\/docknest-recovery\/emergency\/emergency-open\.js \/root\/docknest-kit-files\/emergency\/emergency-open\.js$/m);
});

test('rclone: the build for this server is chosen by uname, an unknown machine stops before any download, and SMB details follow the addresses option', needsShell, () => {
  const drive = { id: 'd1d1d1d1-2222', mode: 'rclone', name: 'Team drive', backend: 'drive', root: '/' };
  const install = restoreCommands({ app: compose, backup: { ...composeBackup, location: { targetId: drive.id, path: '/BACKUP/x.enc' } }, storages: [drive], reveal: hidden })[0].command;
  for (const line of install.split('\n')) assert.ok(commandFits(line), line);
  const run = (machine, check = 1) => spawnSync('sh', ['-c', [`uname() { echo ${machine}; }`, "docker() { echo \"download $*\"; }", `sha256sum() { read -r sum file; echo "sum=$sum"; return ${check}; }`, "python3() { echo unzip; }", "install() { echo \"install $*\"; }", "mkdir() { :; }", "rm() { :; }", install].join('\n')], { encoding: 'utf8' });
  assert.match(run('x86_64').stdout, /download .*rclone-v1\.76\.1-linux-amd64\.zip\nsum=76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31\n$/);
  assert.match(run('aarch64').stdout, /download .*rclone-v1\.76\.1-linux-arm64\.zip\nsum=3eef4b7ed3f71f9d8c37ab63939caafb35f61441819bb91c53b4ce5c1181c698\n$/);
  assert.match(run('x86_64', 0).stdout, /\nsum=76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31\nunzip\ninstall -m 0755 \/root\/rclone-download\/rclone-v1\.76\.1-linux-amd64\/rclone \/usr\/local\/bin\/rclone\n$/);
  const other = run('riscv64', 0);
  assert.equal(other.stdout, 'This server is not x86-64 or arm64. Stop here.\n', 'another machine stops with one plain line: no download, no checksum message, nothing installed');
  assert.equal(other.stderr, '');
  const smb = { id: 'e2e2e2e2-3333', mode: 'rclone', name: 'Office share', backend: 'smb', share: 'family', server: 'nas.example.invalid', serverPort: 1445, domain: 'HOME', root: '/' };
  const connect = reveal => restoreCommands({ app: compose, backup: { ...composeBackup, location: { targetId: smb.id, path: '/BACKUP/x.enc' } }, storages: [smb], reveal })[1].text;
  assert.match(connect(hidden), /^Connect rclone to Office share \(an SMB share\)\. .*Enter the same server, port, domain, user name and password DockNest used\. In the commands below, replace <storage-share> with the name of the share\.$/);
  assert.ok(!/nas\.example|1445|HOME/.test(connect(hidden)));
  assert.match(connect(revealer({ addresses: true })), /Enter the server nas\.example\.invalid, port 1445, domain HOME, and the same user name and password DockNest used\.$/);
});

test('fuzz: any names, paths and images give lines that fit the box, parse in a shell and read back the same', needsShell, () => {
  let seed = 42;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const alphabet = "abcXYZ09 -_./'\"$`\:=@%+,()[]{}<>!?*&;|~#שלום", text = size => Array.from({ length: 1 + Math.floor(next() * size) }, () => alphabet[Math.floor(next() * alphabet.length)]).join('');
  for (let round = 0; round < 150; round++) {
    const size = round % 2 ? 40 : 200, value = text(size);
    const app = { folder: 'app--x', name: 'App', kind: ['container', 'compose', 'static'][round % 3], documentRoot: '/' + text(size), composeFiles: ['/' + text(size)], configFiles: ['/' + text(size)], containers: [text(size)], domains: [text(size)], services: [{ container: text(size), engine: ENGINE_IDS[round % ENGINE_IDS.length], sqliteFiles: ['/' + text(size)] }] };
    const fuzzed = backup([{ name: text(size), image: text(size), mounts: [{ type: 'bind', destination: '/' + text(size) }, { type: 'volume', destination: '/' + text(size) }] }]);
    const script = [...restoreCommands({ app, backup: fuzzed, storages: [sftp], reveal: hidden }).map(item => item.command), checkCommands({ app })].join('\n');
    for (const line of script.split('\n')) assert.ok(commandFits(line), line);
    syntax(script);
    assert.deepEqual(args(fetchCommand(sftp, { path: '/' + value }, '/root/x/out', shown), ['docker']).at(-1), `sftp://192.0.2.10:2222/${value.split('/').map(encodeURIComponent).join('/')}`);
  }
});

const python = ['python3', 'python'].find(name => spawnSync(name, ['-c', 'exit()']).status === 0);
const recorded = async (t, manifest, archives = 0, place = 'package') => {
  const folder = await mkdtemp(join(tmpdir(), 'docknest-guide-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, place), { recursive: true });
  await writeFile(join(folder, place, 'manifest.json'), JSON.stringify(manifest));
  for (let index = 0; index < archives; index++) await writeFile(join(folder, `package/config-${index}.tar`), '');
  return folder;
};
const inPackage = (folder, script, stubs) => spawnSync('sh', ['-c', `python3() { command ${python} "$@"; }\n${stubs}\n${script}`], { cwd: folder, encoding: 'utf8' });
const needsPython = { skip: (!shell || !python) && 'needs a POSIX shell and Python' };

test('an incremental chain creates a container without Compose from its own manifest, and starts nothing when something is missing', needsPython, async t => {
  const app = { ...compose, kind: 'container', composeFiles: [], configFiles: [] }, location = composeBackup.location;
  const chained = (mounts, extra = {}) => ({ ...backup([{ name: 'dana-app', image: 'ghost:5', mounts }]), chain: [location, location], ...extra });
  const mounts = [{ type: 'bind', destination: '/content' }, { type: 'volume', destination: '/data' }], steps = restoreCommands({ app, backup: chained(mounts), storages: [sftp], reveal: hidden }), step = steps.at(-1);
  for (const line of step.command.split('\n')) assert.ok(commandFits(line), line);
  assert.match(step.text, /a folder goes to its Source, and the content of a volume goes into a Docker volume with its Name\. Its environment values are in the snapshot, and under Config, Env in files\/packages\/unpacked\/manifest\.json\. Keep that file private\./);
  const manifest = { snapshotImages: ['sha256:abc'], containers: [{ Config: { Env: ['TOKEN=fake-value'] }, Mounts: [{ Source: '/srv/my app' }, { Name: 'dana-data' }] }] };
  const run = async (value, engine = 'docker', present = 'dana-data', command = step.command) => {
    const folder = await recorded(t, value, 0, 'files/packages/unpacked');
    return inPackage(folder, command, `${engine}() { echo "$*" >&2; case "$1" in volume) [ "$3" = "${present}" ] ;; create) for last; do :; done; [ -n "$last" ] ;; esac; }`);
  };
  const create = 'create --name dana-app --restart unless-stopped --mount type=bind,src=/srv/my app,dst=/content --mount type=volume,src=dana-data,dst=/data sha256:abc', good = await run(manifest);
  assert.deepEqual([good.stdout, good.stderr.trim().split(/\r?\n/)], ['', ['volume inspect dana-data', create, 'start dana-app']]);
  assert.ok(!(good.stderr + JSON.stringify(steps)).includes('fake-value'));
  for (const refused of [await run(manifest, 'docker', 'another'), await run({ ...manifest, snapshotImages: [] })]) {
    assert.equal(refused.stdout.trim(), 'The app was not fully started. An image, a folder or a volume is not in place, or this backup does not hold enough to create the container. If this step created a container, stop it and remove it with docker rm before you run the step again. Remove only that container, never its volumes.');
    assert.doesNotMatch(refused.stderr, /^start /m);
  }
  for (const short of [chained([{ destination: '/data' }]), chained([], { containers: [] }), chained([], { containers: [{ name: '', image: 'ghost:5', mounts: [] }] })]) assert.deepEqual(restoreCommands({ app, backup: short, storages: [sftp], reveal: hidden }).at(-1), { text: 'This backup does not hold enough to create the container, so this guide gives no command that starts it. See what it holds under containers and snapshotImages in files/packages/unpacked/manifest.json, and follow files/packages/unpacked/restore-guide.md.' });
  const rootless = restoreCommands({ app, backup: chained(mounts, { runtime: { engine: 'podman', rootless: true }, idMap: { uid: 1001, gid: 1002, subuid: [100000, 65536], subgid: [200000, 65536] } }), storages: [sftp], reveal: hidden });
  assert.ok(rootless.some(item => item.text.startsWith('This app ran in rootless Podman, and these steps run it as root.')));
  assert.doesNotMatch(rootless.at(-1).command, /docker/);
  assert.deepEqual((await run(manifest, 'podman', 'dana-data', rootless.at(-1).command)).stderr.trim().split(/\r?\n/), ['volume inspect dana-data', create, 'start dana-app']);
});

test('settings files go where the backup recorded them, not where the app keeps them today', needsPython, async t => {
  const files = ['/srv/old/compose.yaml', '/srv/old/env/.env', ...Array.from({ length: 9 }, (_, index) => `/etc/app/part ${index}.conf`)];
  const folder = await recorded(t, { configurationFiles: files }, files.length);
  const step = restoreCommands({ app: { ...compose, composeFiles: ['/srv/new/compose.yaml', '/srv/new/added.yaml'] }, backup: composeBackup, storages: [sftp], reveal: hidden }).find(item => item.text.startsWith('Put the Compose files back.'));
  const { stdout, stderr } = inPackage(folder, step.command, 'mkdir() { :; }\ntar() { while [ "$1" != -xpf ]; do shift; done; echo "$2 $4"; }');
  assert.equal(stderr, '');
  assert.deepEqual(stdout.trim().split(/\r?\n/).sort(), files.map((file, index) => `package/config-${index}.tar ${file.slice(0, file.lastIndexOf('/'))}`).sort());
  const none = await recorded(t, { configurationFiles: [] });
  assert.deepEqual([inPackage(none, step.command, 'mkdir() { echo no; }').stdout, inPackage(none, step.command, '').status], ['', 0]);
});

test('the app starts with the Compose files its containers were started with, only when the backup holds them', needsPython, async t => {
  const step = restoreCommands({ app: compose, backup: composeBackup, storages: [sftp], reveal: hidden }).at(-1), code = step.command.slice(step.command.indexOf('compose() {'), step.command.indexOf('docker tag ')).replace(/ {4}os\.execvp\([^\n]+|os\.execvp\([^\n]+/, 'print(project, found)').replace(/os\.chdir\([^\n]+/, 'print(os.path.dirname(found[0]))');
  const labels = (files, folder = '/srv/shop', project = 'shop') => ({ Config: { Labels: { ...(project === null ? {} : { 'com.docker.compose.project': project }), 'com.docker.compose.project.config_files': files, 'com.docker.compose.project.working_dir': folder } } });
  const start = async (configurationFiles, containers) => inPackage(await recorded(t, { configurationFiles, containers }), code + 'compose up -d', '');
  const good = await start(['/srv/shop/a.yaml', '/srv/shop/b.yaml', '/srv/shop/.env'], [labels('/srv/shop/b.yaml,/srv/shop/a.yaml'), labels('/srv/shop/b.yaml,/srv/shop/a.yaml')]);
  assert.deepEqual([good.stdout.trim().split(/\r?\n/), good.stderr], [['/srv/shop', "shop ['/srv/shop/b.yaml', '/srv/shop/a.yaml']"], ''], 'in the order they were given');
  const managed = await start(['/var/lib/docker/volumes/manager/_data/compose/7/docker-compose.yml'], [labels('/data/compose/7/docker-compose.yml', '/data/compose/7')]);
  assert.match(managed.stdout, /^shop \['\/var\/lib\/docker\/volumes\/manager\/_data\/compose\/7\/docker-compose\.yml'\]/m, 'the same file seen from inside a stack manager, under its own project name and not the folder 7');
  assert.match(step.command, /"compose", "-p", project, \*files/);
  for (const [files, containers] of [[['/srv/shop/a.yaml'], [labels('/srv/shop/a.yaml,/srv/shop/b.yaml')]], [['/srv/shop/a.yaml'], [{ Config: { Labels: null } }]], [['/x/7/c.yml', '/y/7/c.yml'], [labels('/data/7/c.yml')]]]) {
    const refused = await start(files, containers);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /This backup does not prove which Compose files start the app/);
    assert.equal(refused.stdout, '', 'nothing is started');
  }
  for (const [other, names] of [['blog', 'blog, shop'], [null, 'none, shop'], ['', 'none, shop']]) {
    const refused = await start(['/srv/shop/a.yaml'], [labels('/srv/shop/a.yaml'), labels('/srv/shop/a.yaml', '/srv/shop', other)]);
    assert.deepEqual([refused.status, refused.stdout], [1, '']);
    assert.deepEqual(refused.stderr.trim().split(/\r?\n/), ['This backup does not prove which Compose project the app belongs to.', `Recorded: ${names}`, 'Its volumes and networks carry the project name.', 'Run compose up with -p and the right name.']);
  }
});

test('Podman apps get podman commands, and a rootless app says how its file owners change', needsShell, () => {
  const runtime = { engine: 'podman', rootless: false }, app = { ...compose, kind: 'container', composeFiles: [], configFiles: [] };
  const one = backup([{ name: 'shop-db', image: 'docker.io/library/postgres:16', mounts: [{ type: 'volume', destination: '/data' }] }], { runtime });
  const steps = restoreCommands({ app, backup: one, storages: [sftp], reveal: hidden }), text = all(steps.slice(3));
  syntax(text);
  assert.ok(!text.includes('docker'), 'no docker command for the app');
  for (const line of [/^podman load -i package\/images\.tar$/m, /^podman volume create "\$volume"$/m, /podman volume inspect -f/, /^podman create --name shop-db /m, /^podman start shop-db$/m]) assert.match(text, line);
  assert.ok(steps.some(item => item.text === 'This app runs in Podman: install Podman on this server. Then load the saved container images.'));
  assert.ok(!steps.some(item => item.text.includes('rootless')));
  const grouped = restoreCommands({ app: compose, backup: { ...one, containers: [...one.containers, ...composeBackup.containers] }, storages: [sftp], reveal: hidden }).at(-1);
  assert.equal(grouped.text, 'Start the app with its Compose file. podman compose needs podman-compose or Docker Compose on this server. If a Compose file sets pull_policy: always, remove that setting first, so that the saved image is used.');
  assert.match(grouped.command, /os\.execvp\("podman"/);
  const rootless = restoreCommands({ app, backup: { ...one, runtime: { engine: 'podman', rootless: true, user: 'alice', uid: 1001 }, idMap: { uid: 1001, gid: 1002, subuid: [100000, 65536], subgid: [200000, 65536] } }, storages: [sftp], reveal: hidden }), texts = rootless.map(item => item.text);
  const owners = texts.indexOf('This app ran in rootless Podman, and these steps run it as root. Change the owner of every file in the data folders and volumes above before you start the app: user 1001 becomes 0, user 100000 becomes 1, user 100001 becomes 2 and so on; group 1002 becomes 0, group 200000 becomes 1, group 200001 becomes 2 and so on.');
  assert.ok(owners > texts.findIndex(item => item.startsWith('Put each data folder')) && owners < texts.length - 1);
  assert.ok(!texts.join().includes('alice'));
  assert.match(checkCommands({ app: { ...app, runtime } }), /^podman ps --filter 'name=/);
  assert.match(checkCommands({ app: { ...compose, runtime } }), /&& podman compose -p "\$project" /);
  for (const idMap of [null, { uid: 1001, gid: 1002 }, { uid: 1001, gid: 1002, subuid: [], subgid: [200000, 65536] }]) for (const chain of [null, [one.location, one.location]]) {
    const unknown = restoreCommands({ app, backup: { ...one, chain, runtime: { engine: 'podman', rootless: true }, idMap }, storages: [sftp], reveal: hidden }).map(item => item.text);
    const said = unknown.indexOf('This app ran in rootless Podman, and these steps run it as root. This backup does not record the owner numbers, so this guide cannot say how to change them. Do not start the app before the owners of the files in the data folders and volumes above are corrected.');
    assert.ok(said > 0 && said < unknown.length - 1);
  }
});

test('the check of a Compose app asks for the project its containers belong to', needsShell, () => {
  const check = checkCommands({ app: { ...compose, services: [], domains: [] } }), run = projects => spawnSync('sh', ['-c', `cd() { :; }\ndocker() { if [ "$1" = compose ]; then echo "$*"; else printf '%s\\n' ${projects}; fi; }\n${check}`], { encoding: 'utf8' }).stdout.trim();
  for (const line of check.split('\n')) assert.ok(commandFits(line), line);
  assert.equal(run('shop shop'), 'compose -p shop -f /srv/shop/compose.yaml -f /srv/shop/compose.prod.yaml ps');
  assert.equal(run("''"), '', 'no folder name is used in its place');
});
