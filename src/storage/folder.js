import path from 'node:path';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, realpath, rename, rm, stat, statfs, appendFile, open as openFile, access, constants } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { db } from '../db.js';
import { filesystemCapacity } from '../storage-capacity.js';
import { trimTrailing } from '../../shared/trim.js';

export const scheme = 'folder', label = 'Local folder';
const fail = (message, extra = {}) => Object.assign(new Error(message), { status: 400, expose: true, ...extra });
export const FOLDER_MISSING = 'Folder not found. If it is on a separate disk, check that the disk is mounted, then select Test. Nothing stored here was changed or removed.';
export const FOLDER_NOT_RESPONDING = 'The folder is not responding. If it is on a network or USB disk, check the disk and its connection, then select Test. Nothing stored here was changed or removed.';
export const FOLDER_UNMOUNTED = 'The folder looks unmounted: none of the latest backups DockNest recorded there are in it. Check that the right disk is mounted at this folder, then select Test. If it is the right disk and those files were removed, an administrator can select This is the right disk on the Storage page. Nothing stored here was changed or removed.';
export const FOLDER_OTHER_DISK = 'This folder belongs to another DockNest destination, so a different disk looks mounted. Mount the right disk, then select Test. If both destinations really share this folder, an administrator can select This is the right disk on the Storage page. Nothing stored here was changed or removed.';
export const FOLDER_EMPTY = 'This folder holds no DockNest backups, so it does not look like the right disk. Check that the disk is mounted, then select Test. If the backups on it are gone for good, remove the destination and choose Remove the records only. Nothing was changed.';
export const FOLDER_MARKER = '.docknest-destination';
export const folderReads = { timeoutMs: 5000, markRetryMs: 60_000, recordedChecks: 10, recordedParallel: 2, access, realpath, stat, statfs, readdir, readFile: value => readFile(value, 'utf8'), appendFile };
const folderError = (message, status, publicCode, code) => Object.assign(new Error(message), { status, expose: true, publicCode, code });
const folderMissing = () => folderError(FOLDER_MISSING, 409, 'folder_missing', 'FOLDER_MISSING');
const folderNotResponding = () => folderError(FOLDER_NOT_RESPONDING, 503, 'folder_not_responding', 'FOLDER_NOT_RESPONDING');
const folderUnmounted = () => folderError(FOLDER_UNMOUNTED, 409, 'folder_unmounted', 'FOLDER_UNMOUNTED');
const folderOtherDisk = () => folderError(FOLDER_OTHER_DISK, 409, 'folder_other_disk', 'FOLDER_OTHER_DISK');
const folderEmpty = () => folderError(FOLDER_EMPTY, 409, 'folder_empty', 'FOLDER_EMPTY');
const missingCodes = new Set(['ENOENT', 'ENOTDIR']);
const writeRefused = 'DockNest cannot write to this folder. Make it writable by UID 1000, the user DockNest runs as, then select Test.';
const safeFolderErrors = { EACCES: writeRefused, EPERM: writeRefused, EROFS: 'The folder is read-only. Mount it with write access, then select Test.', ENOSPC: 'The disk of this folder is full. Free some space, then select Test.' };
const folderStates = { FOLDER_MISSING: 'missing', FOLDER_NOT_RESPONDING: 'not_responding', FOLDER_UNMOUNTED: 'unmounted', FOLDER_OTHER_DISK: 'other_disk' };
async function bounded(read) {
  let timer;
  try { return await Promise.race([read, new Promise((_, reject) => { timer = setTimeout(() => reject(folderNotResponding()), folderReads.timeoutMs); timer.unref?.(); })]); }
  finally { clearTimeout(timer); }
}
const reading = new Map();
function shared(operation, value, run = () => folderReads[operation](value)) {
  const key = operation + '\u0000' + value;
  if (!reading.has(key)) {
    const read = Promise.resolve().then(run);
    reading.set(key, read);
    read.then(() => reading.delete(key), () => reading.delete(key));
  }
  return bounded(reading.get(key));
}
const newestRecorded = targetId => db.prepare("SELECT path FROM (SELECT path,captured_at AS at FROM backups WHERE path LIKE ? AND id NOT IN (SELECT backup_id FROM backup_main_removed) UNION ALL SELECT path,verified_at FROM backup_copies WHERE target_id=? AND status='verified' AND delete_state IS NULL UNION ALL SELECT path,finished_at FROM manager_backups WHERE target_id=? AND status='completed' AND path IS NOT NULL) ORDER BY at DESC LIMIT ?").all('folder:' + targetId + ':%', targetId, targetId, folderReads.recordedChecks).map(row => row.path);
async function recordedFilePresent(options, base) {
  const recorded = newestRecorded(options.id), prefix = 'folder:' + options.id + ':';
  if (!recorded.length) return null;
  const files = recorded.flatMap(file => { try { const found = path.join(base, ...resolve(options, String(file).startsWith(prefix) ? file.slice(prefix.length) : '').split('/').filter(Boolean)); return [found, found + '.deleting']; } catch { return []; } });
  let next = 0, running = 0, settled = false;
  const checks = new Promise((done, fail) => {
    const finish = (settle, value) => { if (!settled) { settled = true; settle(value); } };
    const launch = () => {
      if (settled) return;
      if (next >= files.length) { if (!running) finish(done, false); return; }
      const file = files[next++];
      running++;
      shared('stat', file).then(attrs => { running--; if (attrs.isFile()) finish(done, true); else launch(); }, error => { running--; if (missingCodes.has(error?.code)) launch(); else finish(fail, error); });
    };
    for (let slot = 0; slot < folderReads.recordedParallel; slot++) launch();
  });
  try { return await bounded(checks); } finally { settled = true; }
}
const markFailures = new Map();
async function markFolder(file, targetId) {
  const key = file + '\u0000' + targetId, failedAt = markFailures.get(key);
  if (failedAt && Date.now() - failedAt < folderReads.markRetryMs) return;
  await shared('mark', key, () => folderReads.appendFile(file, targetId + '\n', { mode: 0o600 })).then(() => markFailures.delete(key), () => markFailures.set(key, Date.now()));
}
const markedBy = file => shared('readFile', file).then(text => String(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean), error => { if (error?.code === 'ENOTDIR') throw folderMissing(); if (error?.code === 'ENOENT') return null; throw error; });
const setupEntry = name => name === FOLDER_MARKER || name === 'lost+found' || name.startsWith('.docknest-probe');
async function mounted(options, base, write) {
  const file = path.join(base, FOLDER_MARKER);
  const owners = await markedBy(file);
  if (owners?.includes(options.id)) return;
  if (await recordedFilePresent(options, base) === false) throw owners ? folderOtherDisk() : folderUnmounted();
  if (write) await markFolder(file, options.id);
}
async function realBase(options) {
  try { return await shared('realpath', String(options.folder ?? '')); }
  catch (error) { if (missingCodes.has(error?.code)) throw folderMissing(); throw error; }
}
async function baseFolder(options, { write = false } = {}) {
  const base = await realBase(options);
  await mounted(options, base, write);
  return base;
}
export async function confirmFolder(options) {
  try {
    const base = await realBase(options);
    if (!(await shared('stat', base)).isDirectory()) throw folderMissing();
    const file = path.join(base, FOLDER_MARKER), key = file + '\u0000' + options.id;
    if (!(await markedBy(file))?.length) {
      const entries = await shared('readdir', path.join(base, ...rootDir(options).split('/').filter(Boolean))).catch(error => { if (missingCodes.has(error?.code)) return []; throw error; });
      if (!entries.some(name => !setupEntry(String(name)))) throw folderEmpty();
    }
    await shared('mark', key, () => folderReads.appendFile(file, options.id + '\n', { mode: 0o600 }));
    markFailures.delete(key);
  } catch (error) { throw safeTestError(error); }
}
export async function folderState(options) {
  try { return (await shared('stat', await baseFolder(options))).isDirectory() ? 'ready' : 'missing'; }
  catch (error) { return folderStates[error?.code] ?? 'unreachable'; }
}
const safeTestError = error => {
  if (error?.publicCode || typeof error?.code !== 'string' || !/^E[A-Z]+$/.test(error.code)) return error;
  return Object.assign(new Error(safeFolderErrors[error.code] || `The folder check failed (${error.code}). Select Test to try again.`), { status: 409, expose: true, code: error.code });
};
const inside = (parent, child) => { const relative = path.relative(parent, child); return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)); };

export async function checkFolder(value) {
  if (!config.localStorage.length) throw fail('Mount a folder into DockNest first, and list its parent in DOCKNEST_LOCAL_STORAGE. See the cloud drives page.', { publicCode: 'folder_not_enabled' });
  const text = String(value ?? '');
  if (!path.isAbsolute(text) || /[\u0000-\u001f\u007f]/.test(text) || text.length > 500) throw fail('Enter the absolute path of the mounted folder.');
  let real;
  try { real = await folderReads.realpath(text); }
  catch (error) {
    if (['EACCES', 'EPERM'].includes(error?.code)) throw fail('DockNest cannot open that folder. Make it and the folders above it readable by UID 1000, the user DockNest runs as.', { publicCode: 'folder_readonly' });
    throw fail('That folder does not exist inside DockNest. Mount it in compose.override.yaml and run docker compose up -d when no job is running.', { publicCode: 'folder_missing' });
  }
  const allowed = [];
  for (const entry of config.localStorage) { try { allowed.push(await realpath(entry)); } catch {  } }
  if (!allowed.some(entry => inside(entry, real))) throw fail('That folder is not inside a path listed in DOCKNEST_LOCAL_STORAGE.', { publicCode: 'folder_not_allowed' });
  const data = await realpath(config.dataDir);
  if (inside(data, real) || inside(real, data)) throw fail('Choose a folder outside the DockNest data folder.', { publicCode: 'folder_in_data' });
  const attrs = await stat(real);
  if (!attrs.isDirectory()) throw fail('That path is not a folder.');
  await folderReads.access(real, constants.R_OK | constants.W_OK).catch(error => { throw fail(error?.code === 'EROFS' ? 'That folder is mounted read-only. Mount it with write access and run docker compose up -d when no job is running.' : 'DockNest cannot write to that folder. Make it writable by UID 1000, the user DockNest runs as.', { publicCode: 'folder_readonly' }); });
  return { path: real, sameDisk: attrs.dev === (await stat(data)).dev };
}

const rootDir = options => options.root === '/' ? '' : trimTrailing(options.root, '/');
export function resolve(options, remote) {
  if (typeof remote !== 'string' || /[\u0000-\u001f\u007f\\]/.test(remote)) throw new Error('Backup path is outside managed folder storage');
  const normalized = path.posix.resolve(remote);
  if (!normalized.startsWith(rootDir(options) + '/') || normalized === rootDir(options) + '/') throw new Error('Backup path is outside managed folder storage');
  return normalized;
}
async function place(options, value, write = false) {
  const base = await baseFolder(options, { write }), target = path.join(base, ...value.split('/').filter(Boolean));
  let probe = target;
  for (;;) {
    try { const real = await shared('realpath', probe); if (!inside(base, real)) throw new Error('Backup path is outside managed folder storage'); break; }
    catch (error) { if (error.code !== 'ENOENT') throw error; const parent = path.dirname(probe); if (parent === probe) break; probe = parent; }
  }
  return target;
}
const syncDirectory = async directory => {
  if (process.platform === 'win32') return;
  const handle = await openFile(directory, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
};
export async function readiness(options) { const attrs = await shared('stat', await baseFolder(options)); if (!attrs.isDirectory()) throw folderMissing(); }
export async function makeDirectory(options, value) { await mkdir(await place(options, value, true), { recursive: true, mode: 0o700 }); }
export async function statFolder(options, value) { const attrs = await shared('stat', await place(options, value)); if (!attrs.isDirectory()) throw new Error('Storage folder missing'); }
export async function statFile(options, value, reading) { const file = await place(options, value), attrs = await shared(reading?.bigint ? 'exact stat' : 'stat', file, () => folderReads.stat(file, reading)); if (!attrs.isFile()) throw new Error('Backup path is not a file'); return attrs; }
export async function openRead(options, value, { start, end } = {}) {
  if ((start !== undefined && (!Number.isSafeInteger(start) || start < 0)) || (end !== undefined && (!Number.isSafeInteger(end) || end < (start || 0)))) throw new Error('Invalid folder read range');
  return createReadStream(await place(options, value), { ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}) });
}
export async function openWrite(options, value) {
  const file = await place(options, value, true);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  return createWriteStream(file, { flags: 'wx', mode: 0o600 });
}
export async function syncFile(options, value) {
  const file = await place(options, value), handle = await openFile(file, process.platform === 'win32' ? 'r+' : 'r');
  try { await handle.sync(); } finally { await handle.close(); }
  await syncDirectory(path.dirname(file));
}
export async function renameFile(options, fromValue, toValue) {
  const from = await place(options, fromValue, true), to = await place(options, toValue, true);
  if (await stat(to).then(() => true, () => false)) throw Object.assign(new Error('Folder destination object already exists'), { code: 'EEXIST' });
  await rename(from, to);
  await syncDirectory(path.dirname(to));
}
export async function removeFile(options, value) { const file = await place(options, value); await rm(file, { force: false }); await syncDirectory(path.dirname(file)); }
export async function removeDirectory(options, value) {
  const directory = await place(options, value);
  for (const name of ['payload.enc.partial', 'payload.enc']) await rm(path.join(directory, name), { force: true });
  await rm(directory, { recursive: false, force: true }).catch(error => { if (error.code !== 'ENOTEMPTY') throw error; });
}
export async function list(options, value) {
  const directory = await place(options, value), found = [];
  const walk = async (dir, prefix) => { for (const entry of await readdir(dir, { withFileTypes: true })) { if (entry.isDirectory()) await walk(path.join(dir, entry.name), prefix + entry.name + '/'); else if (entry.isFile()) found.push({ value: value.replace(/\/+$/, '') + '/' + prefix + entry.name, size: (await stat(path.join(dir, entry.name))).size }); } };
  await walk(directory, '');
  return found;
}
export async function test(options) {
  try { return await probe(options); } catch (error) { throw safeTestError(error); }
}
async function probe(options) {
  await baseFolder(options, { write: true });
  await readiness(options);
  const temporary = rootDir(options) + '/.docknest-probe-' + randomUUID(), published = temporary + '.verified', content = Buffer.from('DockNest storage probe');
  const read = async range => { const parts = []; for await (const chunk of await openRead(options, published, range)) parts.push(chunk); return Buffer.concat(parts).toString(); };
  try {
    await new Promise(async (resolveWrite, reject) => { try { const output = await openWrite(options, temporary); output.once('error', reject).once('finish', resolveWrite); output.end(content); } catch (error) { reject(error); } });
    await syncFile(options, temporary);
    await renameFile(options, temporary, published);
    if (await read() !== content.toString()) throw new Error('Storage read verification failed');
    if (await read({ start: 9, end: 15 }) !== 'storage') throw new Error('Storage ranged read verification failed');
    await removeFile(options, published);
    return { connected: true, writeVerified: true, copyVerified: true, readVerified: true, rangeVerified: true, deleteVerified: true };
  } finally { for (const value of [temporary, published]) await removeFile(options, value).catch(() => {}); }
}
export async function capacity(options, { managedBytes = 0 } = {}) {
  const value = await shared('statfs', await baseFolder(options));
  return { ...filesystemCapacity({ blockSize: value.bsize, blocks: value.blocks, free: value.bfree, available: value.bavail }), backend: 'folder', capacitySource: 'filesystem', estimated: false, targetId: options.id, name: options.name || 'Local folder', managedBytes };
}
