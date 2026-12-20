import path from 'node:path';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, realpath, rename, rm, stat, statfs, writeFile, open as openFile, access, constants } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { db } from '../db.js';
import { filesystemCapacity } from '../storage-capacity.js';
import { trimTrailing } from '../../shared/trim.js';

export const scheme = 'folder', label = 'Local folder';
const fail = (message, extra = {}) => Object.assign(new Error(message), { status: 400, expose: true, ...extra });
export const FOLDER_MISSING = 'Folder not found. If it is on a separate disk, check that the disk is mounted, then select Test. Nothing stored here was changed or removed.';
export const FOLDER_NOT_RESPONDING = 'The folder is not responding. If it is on a network or USB disk, check the disk and its connection, then select Test. Nothing stored here was changed or removed.';
export const FOLDER_UNMOUNTED = 'The folder looks unmounted. It is empty, but DockNest has backups recorded there. Check that the disk is mounted, then select Test. Nothing stored here was changed or removed.';
export const FOLDER_MARKER = '.docknest-destination';
export const folderReads = { timeoutMs: 5000, realpath, stat, statfs, readdir };
const folderError = (message, status, publicCode, code) => Object.assign(new Error(message), { status, expose: true, publicCode, code });
const folderMissing = () => folderError(FOLDER_MISSING, 409, 'folder_missing', 'FOLDER_MISSING');
const folderNotResponding = () => folderError(FOLDER_NOT_RESPONDING, 503, 'folder_not_responding', 'FOLDER_NOT_RESPONDING');
const folderUnmounted = () => folderError(FOLDER_UNMOUNTED, 409, 'folder_unmounted', 'FOLDER_UNMOUNTED');
const missingCodes = new Set(['ENOENT', 'ENOTDIR']);
const writeRefused = 'DockNest cannot write to this folder. Check its permissions, then select Test.';
const safeFolderErrors = { EACCES: writeRefused, EPERM: writeRefused, EROFS: 'The folder is read-only. Mount it with write access, then select Test.', ENOSPC: 'The disk of this folder is full. Free some space, then select Test.' };
const folderStates = { FOLDER_MISSING: 'missing', FOLDER_NOT_RESPONDING: 'not_responding', FOLDER_UNMOUNTED: 'unmounted' };
async function bounded(read) {
  let timer;
  try { return await Promise.race([read, new Promise((_, reject) => { timer = setTimeout(() => reject(folderNotResponding()), folderReads.timeoutMs); timer.unref?.(); })]); }
  finally { clearTimeout(timer); }
}
const reading = new Map();
function shared(operation, value) {
  const key = operation + '\u0000' + value;
  if (!reading.has(key)) {
    const read = Promise.resolve().then(() => folderReads[operation](value));
    reading.set(key, read);
    read.then(() => reading.delete(key), () => reading.delete(key));
  }
  return bounded(reading.get(key));
}
const recordedFiles = targetId => Boolean(db.prepare("SELECT EXISTS(SELECT 1 FROM backups WHERE path LIKE ? AND id NOT IN (SELECT backup_id FROM backup_main_removed)) OR EXISTS(SELECT 1 FROM backup_copies WHERE target_id=? AND status IN ('verified','copying')) OR EXISTS(SELECT 1 FROM manager_backups WHERE target_id=? AND status='completed') OR EXISTS(SELECT 1 FROM manager_backup_copies WHERE target_id=?) AS found").get('folder:' + targetId + ':%', targetId, targetId, targetId).found);
async function mounted(options, base) {
  try { await shared('stat', path.join(base, FOLDER_MARKER)); return; }
  catch (error) { if (error?.code === 'ENOTDIR') throw folderMissing(); if (error?.code !== 'ENOENT') throw error; }
  const root = path.join(base, ...rootDir(options).split('/').filter(Boolean));
  const holdsFiles = await shared('readdir', root).then(names => names.length > 0, error => { if (missingCodes.has(error?.code)) return false; throw error; });
  if (!holdsFiles && recordedFiles(options.id)) throw folderUnmounted();
  await bounded(writeFile(path.join(base, FOLDER_MARKER), 'DockNest storage destination\n', { flag: 'wx', mode: 0o600 })).catch(() => {});
}
async function baseFolder(options) {
  let base;
  try { base = await shared('realpath', String(options.folder ?? '')); }
  catch (error) { if (missingCodes.has(error?.code)) throw folderMissing(); throw error; }
  await mounted(options, base);
  return base;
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
  try { real = await realpath(text); } catch { throw fail('That folder does not exist inside DockNest. Mount it in compose.yaml and restart DockNest.', { publicCode: 'folder_missing' }); }
  const allowed = [];
  for (const entry of config.localStorage) { try { allowed.push(await realpath(entry)); } catch {  } }
  if (!allowed.some(entry => inside(entry, real))) throw fail('That folder is not inside a path listed in DOCKNEST_LOCAL_STORAGE.', { publicCode: 'folder_not_allowed' });
  const data = await realpath(config.dataDir);
  if (inside(data, real) || inside(real, data)) throw fail('Choose a folder outside the DockNest data folder.', { publicCode: 'folder_in_data' });
  const attrs = await stat(real);
  if (!attrs.isDirectory()) throw fail('That path is not a folder.');
  await access(real, constants.R_OK | constants.W_OK).catch(() => { throw fail('DockNest cannot write to that folder. Check its permissions.', { publicCode: 'folder_readonly' }); });
  return { path: real, sameDisk: attrs.dev === (await stat(data)).dev };
}

const rootDir = options => options.root === '/' ? '' : trimTrailing(options.root, '/');
export function resolve(options, remote) {
  if (typeof remote !== 'string' || /[\u0000-\u001f\u007f\\]/.test(remote)) throw new Error('Backup path is outside managed folder storage');
  const normalized = path.posix.resolve(remote);
  if (!normalized.startsWith(rootDir(options) + '/') || normalized === rootDir(options) + '/') throw new Error('Backup path is outside managed folder storage');
  return normalized;
}
async function place(options, value) {
  const base = await baseFolder(options), target = path.join(base, ...value.split('/').filter(Boolean));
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
export async function makeDirectory(options, value) { await mkdir(await place(options, value), { recursive: true, mode: 0o700 }); }
export async function statFile(options, value) { const attrs = await shared('stat', await place(options, value)); if (!attrs.isFile()) throw new Error('Backup path is not a file'); return attrs; }
export async function openRead(options, value, { start, end } = {}) {
  if ((start !== undefined && (!Number.isSafeInteger(start) || start < 0)) || (end !== undefined && (!Number.isSafeInteger(end) || end < (start || 0)))) throw new Error('Invalid folder read range');
  return createReadStream(await place(options, value), { ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}) });
}
export async function openWrite(options, value) {
  const file = await place(options, value);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  return createWriteStream(file, { flags: 'wx', mode: 0o600 });
}
export async function syncFile(options, value) {
  const file = await place(options, value), handle = await openFile(file, process.platform === 'win32' ? 'r+' : 'r');
  try { await handle.sync(); } finally { await handle.close(); }
  await syncDirectory(path.dirname(file));
}
export async function renameFile(options, fromValue, toValue) {
  const from = await place(options, fromValue), to = await place(options, toValue);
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
