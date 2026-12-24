import path from 'node:path';
import { backupRoot } from '../backup-layout.js';
import { commandFits } from './pdf.js';
import { RCLONE_VERSION, RCLONE_SHA256, RCLONE_SHA256_ARM64 } from '../storage/rclone-pin.js';
import { BACKENDS } from '../storage/rclone-errors.js';

export const REPOSITORY = 'https://github.com/DahanItamar/DockNest.git';
export const KIT = '/root/docknest-kit';
export const RESTORE_ROOT = '/root/docknest-restore';
export const PLACEHOLDERS = Object.freeze({
  storageAddress: '<storage-address>', storagePort: '<storage-port>', storageUser: '<storage-user>', storagePassword: '<storage-password>',
  storageBucket: '<storage-bucket>', storageAccessKey: '<storage-access-key>', storageSecretKey: '<storage-secret-key>', storageShare: '<storage-share>', folderDevice: '<disk-or-share>',
});

export function quote(value) {
  const text = String(value);
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
}
const cut = (units, wrap) => {
  const pieces = [];
  let piece = '';
  for (const unit of units) {
    if (piece && !commandFits('  ' + wrap(piece + unit) + ' \\')) { pieces.push(wrap(piece)); piece = ''; }
    piece += unit;
  }
  return [...pieces, wrap(piece)];
};
const single = text => `'${text}'`, double = text => `"${text}"`;
const pieces = value => (commandFits('  ' + quote(value) + ' \\') ? [quote(value)] : cut([...String(value)].map(character => (character === "'" ? `'\\''` : character)), single));
const raw = text => ({ raw: text });
function command(...words) {
  const lines = [];
  let line = '';
  for (const word of words.flat()) {
    const [first, ...rest] = typeof word !== 'object' ? pieces(String(word)) : word.units && !commandFits('  ' + word.raw + ' \\') ? cut(word.units, double) : [word.raw];
    if (line && !commandFits(`${line} ${first} \\`)) { lines.push(line + ' \\'); line = '  ' + first; } else line = line ? `${line} ${first}` : first;
    for (const piece of rest) { lines.push(line + '\\'); line = piece; }
  }
  return [...lines, line].join('\n');
}
const doubleQuoted = character => (character === '!' ? `"'!'"` : /^["\\$`]$/.test(character) ? '\\' + character : character);
function join(...parts) {
  const units = parts.flatMap(part => (typeof part === 'object' ? [part.raw] : [...String(part)].map(doubleQuoted)));
  return { raw: double(units.join('')), units };
}
const field = (...keys) => raw(`$(field ${keys.join(' ')})`);
const assign = (name, word) => raw(`${name}=${word.raw}`);
const TAR = ['tar', '--xattrs', '--acls', '--numeric-owner', '--skip-old-files', '-xpf'];
const pythonFunction = (name, lines) => [`${name}() { python3 -c '`, ...lines, `' "$@"; }`].join('\n');
const fieldIn = from => pythonFunction('field', [
  'import json, sys',
  `value = json.load(open("${from}/manifest.json"))`,
  'for key in sys.argv[1:]:',
  '    value = value[int(key)] if isinstance(value, list) else value[key]',
  'print(value)',
]);
const OWNER = pythonFunction('owner', [
  'import os, sys, tarfile',
  'with tarfile.open(sys.argv[1]) as archive:',
  '    top = archive.next()',
  'os.chown(sys.argv[2], top.uid, top.gid)',
  'os.chmod(sys.argv[2], top.mode)',
]);

const composeIn = (from, engine) => pythonFunction('compose', [
  'import json, os, sys',
  `value = json.load(open("${from}/manifest.json"))`,
  'saved, used, found, projects = value["configurationFiles"], [], [], set()',
  'for item in value["containers"]:',
  '    labels = item["Config"].get("Labels") or {}',
  '    projects.add(labels.get("com.docker.compose.project") or "none")',
  '    folder = labels.get("com.docker.compose.project.working_dir") or "/"',
  '    names = labels.get("com.docker.compose.project.config_files") or ""',
  '    for name in names.split(","):',
  '        file = os.path.join(folder, name.strip())',
  '        if name.strip() and file not in used: used.append(file)',
  'for file in used:',
  '    tail = file.split("/")[-2:]',
  '    same = [one for one in saved if one.split("/")[-2:] == tail]',
  '    found += [file] if file in saved else same if len(same) == 1 else []',
  'if not used or len(found) != len(used):',
  '    print("This backup does not prove which Compose files start the app.",',
  '          "Started with: " + (", ".join(used) or "not recorded"),',
  '          "In this backup: " + (", ".join(saved) or "none"),',
  '          "Put back what is missing, then run compose up with those files.",',
  '          sep="\\n", file=sys.stderr)',
  '    sys.exit(1)',
  'if len(projects) != 1 or "none" in projects:',
  '    print("This backup does not prove which Compose project the app belongs to.",',
  '          "Recorded: " + ", ".join(sorted(projects)),',
  '          "Its volumes and networks carry the project name.",',
  '          "Run compose up with -p and the right name.",',
  '          sep="\\n", file=sys.stderr)',
  '    sys.exit(1)',
  'project = projects.pop()',
  'os.chdir(os.path.dirname(found[0]))',
  'files = [part for file in found for part in ("-f", file)]',
  `os.execvp("${engine}", ["${engine}", "compose", "-p", project, *files, *sys.argv[1:]])`,
]);
export const mountCommand = folder => [command('mkdir', '-p', folder), command('mount', '-o', 'ro', PLACEHOLDERS.folderDevice, folder)].join('\n');
export const engineOf = ({ runtime }) => (runtime?.engine === 'podman' ? { command: 'podman', name: 'Podman' } : { command: 'docker', name: 'Docker' });

export function revealer({ addresses = false, logins = false } = {}) {
  return {
    addresses,
    address: (value, placeholder = PLACEHOLDERS.storageAddress) => (addresses ? value : placeholder),
    login: (value, placeholder) => (logins ? value : placeholder),
  };
}

const hostPort = (host, port) => (host.includes(':') ? `[${host}]` : host) + (port ? `:${port}` : '');
const encodePath = value => value.split('/').map(encodeURIComponent).join('/');
const hostKeyHash = hex => Buffer.from(hex, 'hex').toString('base64');

export const CURL_IMAGE = 'curlimages/curl:8.11.1@sha256:c1fe1679c34d9784c1b0d1e5f62ac0a79fca01fb6377cdd33e90473c6f9f9a69';
export const CURL = 'docknest-curl:8.11.1';
export const STORAGE_KEY = '/root/storage-key';
export const storageHandle = storage => `docknest-${storage.id.slice(0, 8)}`;
export const folderMount = storage => `/mnt/${storageHandle(storage)}`;
const rclonePath = (storage, objectPath, reveal) => `${storageHandle(storage)}:${storage.backend === 'smb' ? reveal.address(storage.share, PLACEHOLDERS.storageShare) + '/' : ''}${objectPath.replace(/^\/+/, '')}`;
export function fetchCommand(storage, { path: objectPath = '', query = '' }, output, reveal) {
  if (storage.mode === 'folder') return output ? command('cp', path.posix.join(folderMount(storage), objectPath), output) : command('ls', '-l', path.posix.join(folderMount(storage), objectPath) + '/');
  if (storage.mode === 'rclone') return output ? command('rclone', 'copyto', rclonePath(storage, objectPath, reveal), output) : command('rclone', 'lsf', rclonePath(storage, objectPath, reveal));
  if (storage.mode !== 's3' && storage.mode !== 'sftp') throw new Error('Unknown storage kind');
  const folder = output ? path.posix.dirname(output) : null, key = storage.mode === 'sftp' && storage.auth === 'key';
  const curl = ['docker', 'run', '--rm', '--user', '0:0', ...(folder ? ['-v', `${folder}:${folder}`, '-w', folder] : []), ...(storage.mode === 'sftp' ? ['-v', '/root/.ssh:/root/.ssh:ro'] : []), ...(key ? ['-v', `${STORAGE_KEY}:${STORAGE_KEY}:ro`] : []), CURL, '--fail', '--silent', '--show-error'];
  const target = output ? ['--output', path.posix.basename(output)] : [];
  if (storage.mode === 's3') {
    const endpoint = new URL(storage.endpoint), host = reveal.address(endpoint.host), bucket = reveal.login(storage.bucket, PLACEHOLDERS.storageBucket), objectKey = encodePath(objectPath) + query;
    const url = storage.pathStyle ? `${endpoint.protocol}//${host}/${bucket}${objectKey ? '/' + objectKey : ''}` : `${endpoint.protocol}//${bucket}.${host}/${objectKey}`;
    return command(curl, '--aws-sigv4', `aws:amz:${storage.region || 'us-east-1'}:s3`, '--user', `${reveal.login(storage.accessKeyId, PLACEHOLDERS.storageAccessKey)}:${reveal.login(storage.secretAccessKey, PLACEHOLDERS.storageSecretKey)}`, target, url);
  }
  const user = reveal.login(storage.username, PLACEHOLDERS.storageUser), url = `sftp://${hostPort(reveal.address(storage.host), reveal.address(storage.port, PLACEHOLDERS.storagePort))}${encodePath(objectPath)}`;
  const login = key ? ['--user', user, '--key', STORAGE_KEY] : ['--user', `${user}:${reveal.login(storage.password, PLACEHOLDERS.storagePassword)}`];
  return command(curl, '--hostpubsha256', hostKeyHash(storage.hostKey), login, target, url);
}
export const KEYSCAN_IMAGE = 'alpine/git:2.47.2@sha256:062a01ad7a0eb17cff382bc5e26086b4d710e56dfdfdf001109a49b6d9bd378c';
const KEYSCAN = [
  'ssh-keyscan -p "$2" -t ed25519,ecdsa,rsa "$1" 2>/dev/null |',
  'while read -r host type key; do',
  '  sum=$(printf %s "$key" | base64 -d 2>/dev/null | sha256sum)',
  '  [ "${sum%% *}" = "$3" ] && echo "$host $type $key"',
  'done > /root/.ssh/known_hosts.docknest',
  'test -s /root/.ssh/known_hosts.docknest || exit 1',
  'cat /root/.ssh/known_hosts.docknest >> /root/.ssh/known_hosts',
].join('\n');
export function trustCommand(storage, reveal) {
  if (storage.mode !== 'sftp') return null;
  return [command('mkdir', '-p', '-m', '0700', '/root/.ssh'), command('docker', 'run', '--rm', '-v', '/root/.ssh:/root/.ssh', '--entrypoint', 'sh', KEYSCAN_IMAGE, '-c', raw(`'${KEYSCAN}'`), 'sh', reveal.address(storage.host), String(reveal.address(storage.port, PLACEHOLDERS.storagePort)), storage.hostKey)].join('\n');
}
export const trusted = (storage, reveal) => (storage.mode === 'sftp' ? [{ text: `${storage.oneOfSeveral ? `Check the key of the storage server for ${storage.name}` : "Check the storage server's key"} against the one DockNest pinned. Nothing is sent before it matches.`, command: trustCommand(storage, reveal) }] : []);
export const storageCheckCommand = (storage, reveal) => fetchCommand(storage, storage.mode === 's3' ? { query: '?list-type=2&max-keys=20' } : { path: backupRoot(storage.root) + (storage.mode === 'folder' ? '' : '/') }, null, reveal);

const RCLONE_FILES = '/root/rclone-download', RCLONE_NAME = `rclone-v${RCLONE_VERSION}-linux-`;
const RCLONE_KINDS = { drive: 'Google Drive', onedrive: 'OneDrive', dropbox: 'Dropbox', webdav: 'a WebDAV server', smb: 'an SMB share' };
const smbSignIn = (storage, reveal) => {
  if (!reveal.addresses) return ` Enter the same server, port, domain, user name and password DockNest used. In the commands below, replace ${PLACEHOLDERS.storageShare} with the name of the share.`;
  const details = [`the server ${storage.server}`, ...(storage.serverPort ? [`port ${storage.serverPort}`] : []), ...(storage.domain ? [`domain ${storage.domain}`] : [])];
  return ` Enter ${details.join(', ')}, and the same user name and password DockNest used.`;
};
const RCLONE_SIGN_IN = {
  drive: () => ' When it asks for the scope, choose read-only access to all files (drive.readonly). That is enough to list and download the backups DockNest wrote. Answer No when it asks about a Shared Drive.',
  onedrive: () => ' Choose the same drive DockNest used.',
  webdav: () => ' Enter the same address, vendor, user name and password DockNest used.',
  smb: smbSignIn,
};
const rcloneInstall = () => ({
  text: `Install rclone ${RCLONE_VERSION}, the tool DockNest used for cloud drives and network shares, and check it is the published file. It picks the build for this server, x86-64 or arm64. If it says the server is neither, or the check does not print OK, stop.`,
  command: [
    command('mkdir', '-p', '-m', '0700', RCLONE_FILES),
    command('rm', '-f', `${RCLONE_FILES}/rclone.zip`),
    command(assign('rclone_amd64', raw(RCLONE_SHA256))),
    command(assign('rclone_arm64', raw(RCLONE_SHA256_ARM64))),
    ['case "$(uname -m)" in', '  x86_64|amd64) arch=amd64 sum=$rclone_amd64 ;;', '  aarch64|arm64) arch=arm64 sum=$rclone_arm64 ;;', "  *) arch= sum= ; echo 'This server is not x86-64 or arm64. Stop here.' ;;", 'esac'].join('\n'),
    command('test', '-n', raw('"$arch"'), raw('&&'), 'docker', 'run', '--rm', '--user', '0:0', '-v', `${RCLONE_FILES}:${RCLONE_FILES}`, '-w', RCLONE_FILES, CURL, '--fail', '--silent', '--show-error', '--location', '--output', 'rclone.zip', join(`https://downloads.rclone.org/v${RCLONE_VERSION}/${RCLONE_NAME}`, raw('$arch'), '.zip')),
    command('test', '-n', raw('"$arch"'), raw('&&'), 'echo', join(raw('$sum'), `  ${RCLONE_FILES}/rclone.zip`), raw('|'), 'sha256sum', '-c', '-', raw('&&'), 'python3', '-m', 'zipfile', '-e', `${RCLONE_FILES}/rclone.zip`, RCLONE_FILES, raw('&&'), 'install', '-m', '0755', join(`${RCLONE_FILES}/${RCLONE_NAME}`, raw('$arch'), '/rclone'), '/usr/local/bin/rclone'),
  ].join('\n'),
});
export function reach(storage, reveal) {
  if (storage.mode === 'sftp') return trusted(storage, reveal);
  if (storage.mode === 'folder') return [
    { text: `Connect the disk or network share behind the local folder ${storage.name} to this server. Mount it read-only, so the folder DockNest used is at ${folderMount(storage)} and nothing on it can change. Replace ${PLACEHOLDERS.folderDevice} with the disk or share. If that folder is inside the disk, mount the disk somewhere else, then bind that folder to ${folderMount(storage)} with mount --bind -o ro. For a network share, add its type: -t nfs for an NFS share (server:/folder), or -t cifs for an SMB share (//server/share) with -o ro,username=${PLACEHOLDERS.storageUser}, and it asks for the password.`, command: mountCommand(folderMount(storage)) },
    { text: `Check that it is the right disk. This lists the backup folder of ${storage.name}.`, command: storageCheckCommand(storage, reveal) },
  ];
  if (storage.mode === 'rclone') return [
    rcloneInstall(),
    { text: `Connect rclone to ${storage.name} (${RCLONE_KINDS[storage.backend] ?? 'a cloud drive'}). Choose New remote and name it ${storageHandle(storage)}. It asks you to sign in. This guide holds no login for it.${RCLONE_SIGN_IN[storage.backend]?.(storage, reveal) ?? ''}${BACKENDS[storage.backend]?.oauth ? ' On a server without a web browser, answer No when it offers to open one and follow what it prints.' : ''}`, command: command('rclone', 'config') },
    { text: `Check that rclone reaches ${storage.name}. This lists its backup folder.`, command: storageCheckCommand(storage, reveal) },
  ];
  return [];
}
const once = steps => steps.filter((item, index) => steps.findIndex(other => other.text === item.text && other.command === item.command) === index);

export function installCommands({ version, kit, storage, reveal, emergency = null }) {
  const files = `${KIT}-files`, steps = [
    { text: 'Download DockNest, the same version that made this guide.', command: [command('git', 'clone', '--branch', `v${version}`, REPOSITORY), command('cd', 'DockNest'), command('npm', 'ci'), command('npm', 'run', 'setup')].join('\n') },
    { text: 'Set the address of the dashboard. Open the file .env and set APP_DOMAIN and APP_ORIGIN.', command: command('nano', '.env') },
    { text: 'Get the download tool. Every download in this guide uses it.', command: [command('docker', 'pull', CURL_IMAGE), command('docker', 'tag', CURL_IMAGE, CURL)].join('\n') },
  ];
  let opened;
  if (kit && storage && emergency) {
    const folder = path.posix.dirname(emergency.kit.path);
    steps.push(
      ...reach(storage, reveal),
      { text: emergency.kit.tool ? 'Copy the emergency kit and the tool that opens it from the backup storage, then check the tool is the one DockNest published.' : 'Copy the emergency folder from the backup storage. The tool that opens the kit is in it.', command: [command('mkdir', '-p', '-m', '0700', `${files}/emergency`), fetchCommand(storage, { path: emergency.kit.tool?.path ?? `${folder}/emergency-open.js` }, `${files}/emergency/emergency-open.js`, reveal), fetchCommand(storage, emergency.kit, `${files}/emergency/${path.posix.basename(emergency.kit.path)}`, reveal), ...(emergency.kit.tool ? [command('echo', `${emergency.kit.tool.sha256}  ${files}/emergency/emergency-open.js`, raw('|'), 'sha256sum', '-c', '-')] : [])].join('\n') },
      { text: emergency.kit.tool ? 'Ask the people who hold the parts to type them in, one at a time, when the tool asks. The tool is checked first. If the check does not print OK, stop: the tool is not the one DockNest published.' : 'Ask the people who hold the parts to type them in, one at a time, when the tool asks.', command: [command('cd', `${files}/emergency`), emergency.kit.tool ? command('echo', `${emergency.kit.tool.sha256}  emergency-open.js`, raw('|'), 'sha256sum', '-c', '-', raw('&&'), 'node', 'emergency-open.js', 'open', '.', `${files}/opened`) : command('node', 'emergency-open.js', 'open', '.', `${files}/opened`), command('cd', raw('-'))].join('\n') },
    );
    opened = { kit: `${files}/opened/docknest-recovery.dkit`, passphrase: `${files}/opened/recovery-passphrase.txt` };
  } else if (kit && storage) {
    steps.push(
      ...reach(storage, reveal),
      { text: 'Download the newest recovery kit from the backup storage.', command: [command('mkdir', '-p', '-m', '0700', files), fetchCommand(storage, kit, `${files}/docknest-recovery.dkit`, reveal)].join('\n') },
      { text: 'Type the recovery passphrase into a private file. It is not in this guide.', command: [command('install', '-m', '600', '/dev/null', `${files}/recovery.passphrase`), command('nano', `${files}/recovery.passphrase`)].join('\n') },
    );
    opened = { kit: `${files}/docknest-recovery.dkit`, passphrase: `${files}/recovery.passphrase` };
  }
  if (opened) {
    steps.push(
      { text: 'Open the recovery kit. It holds DockNest\'s database, its master key and the recovery tools.', command: command('node', 'scripts/recovery-kit.js', 'restore', opened.kit, KIT, opened.passphrase) },
      { text: 'Put the master key and the database in place.', command: [command('cp', `${KIT}/master.key`, 'data/master.key'), command('docker', 'volume', 'create', 'docknest_state'), command('docker', 'run', '--rm', '-v', 'docknest_state:/data', '-v', `${KIT}:/kit:ro`, 'node:24-bookworm-slim', 'sh', '-c', 'cp /kit/state.sqlite /data/state.sqlite && chown 1000:1000 /data/state.sqlite')].join('\n') },
    );
  }
  steps.push({ text: 'Start DockNest. It gets its HTTPS certificate by itself. If you run your own HTTPS reverse proxy, leave out --profile https.', command: command('docker', 'compose', '--profile', 'https', 'up', '-d', '--build') });
  return steps;
}

const appFolder = app => `${RESTORE_ROOT}/${app.folder}`;
const composeArgs = files => files.flatMap(file => ['-f', file]);
const restorable = mount => mount.type === 'bind' || mount.type === 'volume';

export function restoreCommands({ app, backup, storages, reveal }) {
  const folder = appFolder(app), steps = [], locations = backup.chain ?? [backup.location], from = backup.chain ? 'files/packages/unpacked' : 'package', engine = engineOf(backup);
  const placed = locations.map(location => ({ location, storage: storages.find(item => item.id === location.targetId) }));
  if (placed.some(item => !item.storage)) throw new Error('A backup is on storage this guide does not know');
  const sources = [...new Set(placed.map(item => item.storage))], fileName = item => path.posix.basename(item.location.path);
  const fetchAll = placed.map(item => fetchCommand(item.storage, item.location, `${folder}/${fileName(item)}`, reveal));
  steps.push(...once(sources.flatMap(item => reach(item, reveal))));
  steps.push({ text: `Make a private folder for this app and ${sources.every(item => item.mode === 'folder') ? 'copy' : 'download'} its backup ${sources.length > 1 ? `into it. Its files are on more than one storage: ${sources.map(item => `${item.name} holds ${placed.filter(file => file.storage === item).map(fileName).join(', ')}`).join('; ')}.` : `from ${sources[0].name} into it.`}`, command: [command('mkdir', '-p', '-m', '0700', folder), command('cd', folder), ...fetchAll].join('\n') });
  if (backup.chain) {
    steps.push({ text: 'Check and decrypt the whole backup chain with the recovery kit.', command: command('node', `${KIT}/recovery/decrypt-backup.js`, '--chain', backup.fileName, `${KIT}/master.key`, 'chain') });
    steps.push({ text: 'Rebuild the files. It prints where each folder belongs and the images to load, in order. Put each folder there and load each image before you start the app.', command: command('python3', `${KIT}/recovery/helper.py`, 'restore-chain', 'chain', 'files') });
    steps.push(...ownerSteps(backup), settingsStep(app, from), ...outsideSteps(backup, from), startStep(app, backup, from));
    return steps;
  }
  steps.push({ text: 'Decrypt the backup with the recovery kit and unpack it.', command: [command('node', `${KIT}/recovery/decrypt-backup.js`, backup.fileName, `${KIT}/master.key`, 'payload.tar.gz'), command('mkdir', '-m', '0700', 'package'), command('tar', '-xzf', 'payload.tar.gz', '-C', 'package')].join('\n') });
  if (app.kind === 'static') {
    const parent = raw('"$(dirname "$root")"');
    steps.push({ text: 'Put the website files back in their folder. Files already there are kept.', command: [fieldIn(from), command(assign('root', join(field('documentRoot')))), command('mkdir', '-p', parent, raw('&&'), TAR, 'package/static-files.tar', '-C', parent)].join('\n') });
    steps.push(settingsStep(app, from), ...outsideSteps(backup, from), startStep(app, backup, from));
    return steps;
  }
  steps.push({ text: engine.command === 'podman' ? 'This app runs in Podman: install Podman on this server. Then load the saved container images.' : 'Load the saved container images.', command: command(engine.command, 'load', '-i', 'package/images.tar') });
  const mounts = backup.containers.flatMap((container, index) => container.mounts.map((mount, position) => ({ index, position, mount }))).filter(item => restorable(item.mount) && !item.mount.leftOut);
  if (mounts.length) {
    const archive = ({ index, position }) => `package/mount-${index}-${position}.tar`;
    const restoreMount = item => (item.mount.type === 'volume' ? [
      command(assign('volume', join(field('containers', item.index, 'Mounts', item.position, 'Name')))),
      command(engine.command, 'volume', 'create', raw('"$volume"')),
      command(assign('dst', raw(`"$(${engine.command} volume inspect -f '{{.Mountpoint}}' "$volume")"`))),
      command(TAR, archive(item), '--strip-components=1', '-C', raw('"$dst"'), raw('&&'), 'owner', archive(item), raw('"$dst"')),
    ] : [
      command(assign('src', join(field('containers', item.index, 'Mounts', item.position, 'Source')))),
      command('mkdir', '-p', raw('"$(dirname "$src")"'), raw('&&'), TAR, archive(item), '-C', raw('"$(dirname "$src")"')),
    ]).join('\n');
    const helpers = mounts.some(item => item.mount.type === 'volume') ? [fieldIn(from), OWNER] : [fieldIn(from)];
    steps.push({ text: `Put each data folder and ${engine.name} volume back. Files already there are kept.`, command: [...helpers, ...mounts.map(restoreMount)].join('\n') });
  }
  steps.push(...ownerSteps(backup), settingsStep(app, from), ...outsideSteps(backup, from));
  if (backup.dumps?.length) steps.push({ text: `This backup saved ${backup.dumps.join(', ')} as an online dump, so its data folder is empty. Before you start the whole app, start only that database and load its dump with the steps this prints.`, command: command('sed', '-n', '/^# Database dumps/,$p', 'package/restore-guide.md') });
  steps.push(startStep(app, backup, from));
  return steps;
}

const owners = (kind, own, first) => `${kind} ${own} becomes 0, ${kind} ${first} becomes 1, ${kind} ${first + 1} becomes 2 and so on`;
const ownerSteps = ({ runtime, idMap }) => {
  if (!runtime?.rootless) return [];
  const [uid, gid, firstUser, firstGroup] = [idMap?.uid, idMap?.gid, idMap?.subuid?.[0], idMap?.subgid?.[0]], known = [uid, gid, firstUser, firstGroup].every(Number.isInteger);
  return [{ text: `This app ran in rootless ${engineOf({ runtime }).name}, and these steps run it as root. ${known ? `Change the owner of every file in the data folders and volumes above before you start the app: ${owners('user', uid, firstUser)}; ${owners('group', gid, firstGroup)}.` : 'This backup does not record the owner numbers, so this guide cannot say how to change them. Do not start the app before the owners of the files in the data folders and volumes above are corrected.'}` }];
};
const settingsStep = (app, from) => ({
  text: `${app.composeFiles?.length ? 'Put the Compose files back.' : `Put the ${app.kind === 'static' ? 'nginx settings' : 'settings files'} back, if this backup holds any.`} Each one goes where the backup recorded it. Files already there are kept.`,
  command: [
    fieldIn(from),
    `for archive in ${from}/config-*.tar; do`,
    '  [ -e "$archive" ] || continue',
    '  index="${archive##*config-}"',
    '  file="$(field configurationFiles "${index%.tar}")" || break',
    '  mkdir -p "$(dirname "$file")" &&',
    command(TAR, raw('"$archive"'), '-C', raw('"$(dirname "$file")"')),
    'done',
  ].join('\n'),
});
const ownedBy = folder => ['-o', String(folder.uid), '-g', String(folder.gid), '-m', folder.mode.toString(8).padStart(4, '0')];
const emptyFolder = ({ path: place, folder }) => (folder.type === 'file'
  ? [command('mkdir', '-p', path.posix.dirname(place)), command('test', '-e', place, raw('||'), 'install', ownedBy(folder), '/dev/null', place)].join('\n')
  : command('test', '-e', place, raw('||'), 'install', '-d', ownedBy(folder), place));
const emptyVolume = ({ volume, folder }, engine) => [
  command(assign('volume', join(volume))),
  command(engine.command, 'volume', 'inspect', raw('"$volume"'), raw('>'), '/dev/null', raw('2>&1'), raw('||'), raw('{'), engine.command, 'volume', 'create', raw('"$volume"'), raw('&&'), 'install', '-d', ownedBy(folder), raw(`"$(${engine.command} volume inspect -f '{{.Mountpoint}}' "$volume")"; }`)),
].join('\n');
const temporaryStep = (folders, engine) => ({
  text: `Make the folders for temporary data. This backup does not hold what was in them, and the app fills them again: ${folders.map(item => item.path).join(', ')}. Folders already there are kept.`,
  command: folders.map(item => (item.volume ? emptyVolume(item, engine) : emptyFolder(item))).join('\n'),
});
const outsideSteps = ({ outside, ...backup }, from) => (!outside ? [{ text: `DockNest cannot read which folders this backup leaves out. Look for excludedPaths in ${from}/manifest.json and put back what the app needs. Do not start the app before that.` }] : [
  ...(outside.required.length ? [{ text: `Put these folders back yourself. The app needs them, and this backup does not hold them: ${outside.required.join(', ')}. Do not start the app before they are there.${outside.volumes?.length ? ` ${outside.volumes.map(item => `${item.path} is the content of the ${engineOf(backup).name} volume ${item.volume}`).join('; ')}: create the volume and put its content back.` : ''}` }] : []),
  ...(outside.temporary?.length ? [temporaryStep(outside.temporary, engineOf(backup))] : []),
  ...(outside.other.length ? [{ text: `For your information: this backup also leaves out ${outside.other.join(', ')}. It is not marked as needed for a restore.` }] : []),
]);

function startStep(app, backup, from) {
  const engine = engineOf(backup);
  if (app.kind === 'static') return { text: 'Check the nginx settings and reload nginx.', command: [command('nginx', '-t'), command('systemctl', 'reload', 'nginx')].join('\n') };
  const tags = backup.containers.map(container => container.image), unique = image => tags.filter(tag => tag === image).length === 1;
  if (app.composeFiles?.length) {
    const image = (container, index) => (unique(container.image) ? field('snapshotImages', index) : field('containers', index, 'Image'));
    const tagging = backup.containers.flatMap((container, index) => (/@|^(sha256:)?[a-f0-9]{64}$/.test(container.image) ? [] : [command(engine.command, 'tag', join(image(container, index)), container.image, raw('&&'))]));
    return { text: `Start the app with its Compose file.${engine.command === 'podman' ? ' podman compose needs podman-compose or Docker Compose on this server.' : ''}${backup.chain ? placing(backup, from, engine) : ''} If a Compose file sets pull_policy: always, remove that setting first, so that the saved image is used.`, command: [fieldIn(from), composeIn(from, engine.command), ...tagging, command('compose', 'up', '-d')].join('\n') };
  }
  const present = (container, index) => container.mounts.flatMap((mount, position) => (mount.type === 'volume' && mount.leftOut === 'external' ? [engine.command, 'volume', 'inspect', join(field('containers', index, 'Mounts', position, 'Name')), raw('>'), '/dev/null', raw('&&')] : []));
  const creates = backup.containers.map((container, index) => [...(backup.chain ? [] : present(container, index)), engine.command, 'create', '--name', container.name, '--restart', 'unless-stopped',
    ...container.mounts.flatMap((mount, position) => (restorable(mount) ? ['--mount', join(`type=${mount.type},src=`, field('containers', index, 'Mounts', position, mount.type === 'volume' ? 'Name' : 'Source'), `,dst=${mount.destination}`)] : [])),
    join(field('snapshotImages', index))]), starts = backup.containers.map(container => [engine.command, 'start', container.name]);
  if (backup.chain) return chainStart(backup, from, engine, creates, starts);
  return { text: 'Create the container from its saved snapshot and start it. Ports and networks are set as the expert guide in the package says.', command: [fieldIn(from), ...[...creates, ...starts].map(words => command(words))].join('\n') };
}

const creatable = ({ name, image, mounts }) => Boolean(name && image) && mounts.every(mount => mount.type === 'tmpfs' || (restorable(mount) && mount.destination));
const placing = ({ containers }, from, engine) => (containers.some(container => container.mounts.some(mount => restorable(mount) && !mount.leftOut)) ? ` First put every rebuilt folder in place. ${from}/manifest.json names the place under containers, Mounts: a folder goes to its Source, and the content of a volume goes into a ${engine.name} volume with its Name.` : '');
function chainStart({ containers }, from, engine, creates, starts) {
  if (!containers.length || !containers.every(creatable)) return { text: `This backup does not hold enough to create the container, so this guide gives no command that starts it. See what it holds under containers and snapshotImages in ${from}/manifest.json, and follow ${from}/restore-guide.md.` };
  const volumes = containers.flatMap((container, index) => container.mounts.flatMap((mount, position) => (mount.type === 'volume' ? [[engine.command, 'volume', 'inspect', join(field('containers', index, 'Mounts', position, 'Name')), raw('>'), '/dev/null']] : [])));
  return {
    text: `Create the container from its saved snapshot and start it.${placing({ containers }, from, engine)} Its environment values are in the snapshot, and under Config, Env in ${from}/manifest.json. Keep that file private. Ports and networks are set as the expert guide in the package says.`,
    command: [fieldIn(from), command(...[...volumes, ...creates, ...starts].flatMap((words, index) => (index ? [raw('&&'), ...words] : words)), raw('||'), 'echo', `The app was not fully started. An image, a folder or a volume is not in place, or this backup does not hold enough to create the container. If this step created a container, stop it and remove it with ${engine.command} rm before you run the step again. Remove only that container, never its volumes.`)].join('\n'),
  };
}

const ENGINE_CHECKS = {
  postgres: (engine, container) => command(engine, 'exec', container, 'pg_isready'),
  mysql: (engine, container) => command(engine, 'exec', container, 'mysqladmin', 'ping'),
  mariadb: (engine, container) => command(engine, 'exec', container, 'mariadb-admin', 'ping'),
  redis: (engine, container) => command(engine, 'exec', container, 'redis-cli', 'ping'),
  mongo: (engine, container) => command(engine, 'exec', container, 'mongosh', '--quiet', '--eval', 'db.runCommand({ ping: 1 }).ok'),
};
export const CHECKED_ENGINES = Object.freeze([...Object.keys(ENGINE_CHECKS), 'sqlite']);

export function checkCommands({ app }) {
  const lines = [], engine = engineOf(app).command;
  if (app.kind === 'static') lines.push(command('nginx', '-t'));
  else if (app.composeFiles?.length) lines.push('project="$(', command(engine, 'container', 'inspect', '-f', '{{index .Config.Labels "com.docker.compose.project"}}', app.containers, raw('|'), 'sort', '-u'), ')"', command('test', '-n', raw('"$project"'), raw('&&'), 'cd', path.posix.dirname(app.composeFiles[0]), raw('&&'), engine, 'compose', '-p', raw('"$project"'), composeArgs(app.composeFiles), 'ps'));
  else for (const container of app.containers ?? []) lines.push(command(engine, 'ps', '--filter', `name=^${container}$`));
  for (const service of app.services ?? []) {
    if (ENGINE_CHECKS[service.engine]) lines.push(ENGINE_CHECKS[service.engine](engine, service.container));
    for (const file of service.sqliteFiles ?? []) {
      const copy = `${appFolder(app)}/check-${path.posix.basename(file)}`;
      lines.push(command(engine, 'cp', `${service.container}:${file}`, copy, raw('&&'), 'python3', '-c', "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('PRAGMA integrity_check').fetchone()[0])", copy));
    }
  }
  for (const domain of app.domains ?? []) lines.push(command('curl', '--fail', '--silent', '--show-error', '--output', '/dev/null', '--write-out', '%{http_code}\\n', `https://${domain}/`));
  return lines.join('\n');
}
