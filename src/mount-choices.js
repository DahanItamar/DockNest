import { z } from 'zod';

export const MOUNT_MODES = Object.freeze(['external', 'temporary']);
const folderPath = z.string().min(2).max(4096).refine(value => value.startsWith('/') && !/[\u0000-\u001f\u007f]/.test(value) && value === '/' + value.split('/').filter(part => part && part !== '.' && part !== '..').join('/'), 'Use the folder path exactly as Docker shows it.');
const containerName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/);

export function mountExclusionSchema(linuxPath) {
  return z.object({
    source: z.string(), path: z.string(), reason: z.string().trim().min(1).max(300), requiredForRestore: z.boolean().optional(),
    mode: z.enum(MOUNT_MODES).optional(),
    confirmed: z.object({ filesystem: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/), destinations: z.array(z.object({ container: containerName, destination: z.string().min(1).max(4096).refine(value => value.startsWith('/') && !/[\u0000-\u001f\u007f]/.test(value)) })).min(1).max(100) }).optional(),
  }).superRefine((item, context) => {
    const issue = message => context.addIssue({ code: 'custom', message });
    const checkPaths = schema => ['source', 'path'].forEach(key => schema.safeParse(item[key]).error?.issues.forEach(({ message }) => context.addIssue({ code: 'custom', message, path: [key] })));
    if (item.path !== item.source) {
      checkPaths(linuxPath);
      if (item.mode || item.confirmed) issue('External storage and Temporary data are choices for a whole folder, not for a path inside one.');
      return;
    }
    checkPaths(folderPath);
    if (!item.mode) issue('Choose External storage or Temporary data for the folder.');
    if (!item.confirmed) issue('Confirm where the app uses the folder.');
    if (item.requiredForRestore !== undefined && item.requiredForRestore !== (item.mode === 'external')) issue('External storage must be attached again on a restore, and temporary data starts empty.');
  });
}
export const mountExclusionsSchema = linuxPath => z.array(mountExclusionSchema(linuxPath)).max(50).superRefine((items, context) => {
  const whole = new Set(items.filter(item => item.path === item.source).map(item => item.source));
  if (items.some((item, index) => whole.has(item.source) && items.findIndex(other => other.source === item.source) !== index)) context.addIssue({ code: 'custom', message: 'A folder can have only one choice.' });
});
export const restoreCapturedPath = folderPath;

const list = value => (Array.isArray(value) ? value : []);
export const wholeChoices = exclusions => list(exclusions).filter(item => typeof item?.source === 'string' && item.path === item.source && MOUNT_MODES.includes(item.mode));
export const requiredParts = exclusions => list(exclusions).filter(item => typeof item?.path === 'string' && item.path !== item.source && item.requiredForRestore === true).map(item => item.path);
const excluded = manifest => manifest?.excludedPaths || manifest?.backupPlan?.coverage?.excludedPaths;
const places = item => list(item.confirmed?.destinations).filter(place => typeof place?.container === 'string' && typeof place.destination === 'string').map(({ container, destination }) => ({ container, destination }));
const whole = (value, fallback, limit) => (Number.isInteger(value) && value >= 0 && value <= limit ? value : fallback);

export const leftOutFolders = manifest => wholeChoices(excluded(manifest)).map(item => ({
  path: item.path, mode: item.mode, filesystem: typeof item.confirmed?.filesystem === 'string' ? item.confirmed.filesystem : null, destinations: places(item),
  ...(item.mountType === 'volume' && typeof item.name === 'string' ? { volume: item.name } : {}),
  ...(item.mode === 'temporary' ? { folder: { type: item.folder?.type === 'file' ? 'file' : 'folder', uid: whole(item.folder?.uid, 0, 2 ** 32 - 1), gid: whole(item.folder?.gid, 0, 2 ** 32 - 1), mode: whole(item.folder?.mode, 0o755, 0o3777) } } : {}),
}));

export const withoutFileNames = found => (Array.isArray(found?.folders) ? { ...found, folders: found.folders.map(({ sqliteFile, ...folder }) => (sqliteFile ? { ...folder, sqliteInside: true } : folder)) } : found);

export function folderPlaces(exclusions, placed) {
  const known = new Map(list(placed).map(item => [item.source, item])), changes = [];
  const mountExclusions = list(exclusions).map(item => {
    const place = item?.mode === 'temporary' && item.path === item.source && item.confirmed ? known.get(item.source) : null;
    if (!place || (place.was && place.was !== item.confirmed.filesystem) || (place.placed === item.source && place.filesystem === item.confirmed.filesystem)) return item;
    changes.push({ from: { source: item.source, filesystem: item.confirmed.filesystem }, to: { source: place.placed, filesystem: place.filesystem } });
    return { ...item, source: place.placed, path: place.placed, confirmed: { ...item.confirmed, filesystem: place.filesystem } };
  });
  return { mountExclusions, changes };
}

export function restoreFolders(manifest, attached) {
  const folders = leftOutFolders(manifest), references = new Map(list(attached?.references).map(item => [item.capturedPath, item]));
  const inside = list(excluded(manifest)).filter(item => typeof item?.path === 'string' && item.path !== item.source && item.requiredForRestore).map(item => ({ path: item.path, filesystem: null, destinations: [] }));
  return {
    externalFolders: [...folders.filter(item => item.mode === 'external'), ...inside].map(({ path, filesystem, destinations }) => ({ path, filesystem, destinations, attachedFrom: references.get(path)?.source ?? null, empty: references.get(path)?.empty === true })),
    temporaryFolders: folders.filter(item => item.mode === 'temporary').map(({ path, destinations }) => ({ path, destinations })),
  };
}
