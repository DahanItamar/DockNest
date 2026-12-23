import { MAINTENANCE_THEMES, maintenanceLine } from './maintenance-design.js';

const list = (...values) => Object.freeze(values);
export const MAINTENANCE_BLOCKS = list('logo', 'status', 'title', 'message', 'art', 'button', 'contact', 'closing');
export const ALWAYS_SHOWN = list('title', 'message');
export const LOOK_CHOICES = Object.freeze({
  layout: list('center', 'side', 'columns', 'bottom'), width: list('narrow', 'normal', 'wide'), card: list('none', 'solid', 'clear'), corners: list('square', 'rounded', 'round'),
  font: list('modern', 'system', 'classic', 'typewriter'), size: list('small', 'normal', 'large', 'huge'), button: list('filled', 'outline', 'link'),
});
export const BACKGROUND_CHOICES = Object.freeze({ type: list('plain', 'color', 'gradient', 'picture'), direction: list('down', 'across', 'diagonal', 'center'), focus: list('top', 'center', 'bottom'), shade: list('dark', 'light') });
export const SHADE_STRENGTH = Object.freeze({ dark: Object.freeze({ min: 55, max: 85 }), light: Object.freeze({ min: 50, max: 85 }) });
export const CUSTOM_LIMITS = Object.freeze({ designs: 50, name: 60, fileBytes: 600 * 1024 });

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const hasExactly = (value, keys) => isObject(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const isColor = value => typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
const readBackgrounds = Object.freeze({
  plain: value => hasExactly(value, ['type']) && { type: 'plain' },
  color: value => hasExactly(value, ['type', 'color']) && (value.color === 'accent' || isColor(value.color)) && { type: 'color', color: value.color === 'accent' ? 'accent' : value.color.toUpperCase() },
  gradient: value => hasExactly(value, ['type', 'from', 'to', 'direction']) && isColor(value.from) && isColor(value.to) && BACKGROUND_CHOICES.direction.includes(value.direction)
    && { type: 'gradient', from: value.from.toUpperCase(), to: value.to.toUpperCase(), direction: value.direction },
  picture: value => {
    if (!hasExactly(value, ['type', 'focus', 'shade', 'strength'])) return null;
    const { focus, shade, strength } = value;
    if (!BACKGROUND_CHOICES.focus.includes(focus) || !BACKGROUND_CHOICES.shade.includes(shade) || !Number.isInteger(strength)) return null;
    return strength >= SHADE_STRENGTH[shade].min && strength <= SHADE_STRENGTH[shade].max && { type: 'picture', focus, shade, strength };
  },
});
const readBackground = value => (BACKGROUND_CHOICES.type.includes(value?.type) && readBackgrounds[value.type](value)) || null;
function readBlocks(value) {
  if (!Array.isArray(value) || value.length !== MAINTENANCE_BLOCKS.length || new Set(value.map(block => block?.id)).size !== value.length) return null;
  const valid = value.every(block => hasExactly(block, ['id', 'shown']) && MAINTENANCE_BLOCKS.includes(block.id) && typeof block.shown === 'boolean' && (block.shown || !ALWAYS_SHOWN.includes(block.id)));
  return valid ? value.map(({ id, shown }) => ({ id, shown })) : null;
}
const LOOK_FIELDS = list(...Object.keys(LOOK_CHOICES), 'background', 'blocks');
export function lookProblem(value) {
  if (!isObject(value)) return 'look';
  const extra = Object.keys(value).some(key => !LOOK_FIELDS.includes(key));
  const wrong = Object.keys(LOOK_CHOICES).find(field => !LOOK_CHOICES[field].includes(value[field]));
  return extra ? 'look' : wrong ?? (!readBackground(value.background) ? 'background' : !readBlocks(value.blocks) ? 'blocks' : null);
}
export function maintenanceLook(value) {
  if (lookProblem(value)) return null;
  return { ...Object.fromEntries(Object.keys(LOOK_CHOICES).map(field => [field, value[field]])), background: readBackground(value.background), blocks: readBlocks(value.blocks) };
}

const start = (changes, ...hidden) => ({
  layout: 'center', width: 'normal', card: 'none', corners: 'rounded', font: 'modern', size: 'normal', button: 'filled', background: { type: 'plain' },
  blocks: MAINTENANCE_BLOCKS.map(id => ({ id, shown: !hidden.includes(id) })), ...changes,
});
const STARTING_LOOKS = Object.freeze({
  business: () => start({ card: 'solid' }, 'art'),
  bold: () => start({ layout: 'bottom', width: 'wide', size: 'huge', background: { type: 'color', color: 'accent' } }, 'art'),
  centered: () => start({ corners: 'round', size: 'large' }),
  letter: () => start({ card: 'solid', corners: 'square', font: 'classic' }, 'art'),
  status: () => start({ layout: 'side', card: 'solid' }, 'art'),
  terminal: () => start({ layout: 'side', card: 'solid', font: 'typewriter', background: { type: 'color', color: '#0D1117' } }, 'art'),
  split: () => start({ layout: 'columns', width: 'wide' }),
  minimal: () => start({ button: 'link' }, 'status', 'art', 'closing'),
  ticket: () => start({ layout: 'columns', width: 'wide', card: 'solid', corners: 'round' }),
});
export const startingLook = theme => STARTING_LOOKS[theme]();

export function freeName(wanted, taken) {
  const used = new Set(taken.map(name => name.toLowerCase())), fit = (name, end) => name.slice(0, CUSTOM_LIMITS.name - end.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + end;
  const base = fit(maintenanceLine(wanted), '') || 'My design';
  let name = base;
  for (let number = 2; used.has(name.toLowerCase()); number++) name = fit(base, ` (${number})`);
  return name;
}

const FILE_FORMAT = 'docknest-maintenance-design', FILE_VERSION = 1, FILE_FIELDS = list('format', 'version', 'name', 'kind', 'base', 'look', 'picture');
const PICTURE_TYPES = list('image/png', 'image/jpeg', 'image/webp'), BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
export const DESIGN_FILE_MESSAGES = Object.freeze({
  large: 'This file is too large. A design file has at most 600 KB.',
  other: 'This is not a DockNest design file.',
  newer: 'This design was made with a newer DockNest. Update DockNest first.',
  damaged: 'This design file is damaged or was changed by hand.',
});
const refuse = reason => { throw Object.assign(new Error(DESIGN_FILE_MESSAGES[reason]), { reason }); };
export function writeDesignFile({ name, base, look }, picture = null) {
  return JSON.stringify({ format: FILE_FORMAT, version: FILE_VERSION, name, kind: 'blocks', base, look: maintenanceLook(look), picture: picture && { type: picture.type, data: picture.data } }, null, 1);
}
export function readDesignFile(text) {
  if (text.length > CUSTOM_LIMITS.fileBytes) refuse('large');
  let file;
  try { file = JSON.parse(text.replace(/^\ufeff/, '')); } catch { refuse('other'); }
  if (file?.format !== FILE_FORMAT) refuse('other');
  if (Number.isInteger(file.version) && file.version > FILE_VERSION) refuse('newer');
  const look = maintenanceLook(file.look), name = typeof file.name === 'string' ? maintenanceLine(file.name) : '', { picture } = file;
  if (!hasExactly(file, FILE_FIELDS) || file.version !== FILE_VERSION || file.kind !== 'blocks' || !MAINTENANCE_THEMES.includes(file.base) || !look || !name || name.length > CUSTOM_LIMITS.name) refuse('damaged');
  if (look.background.type !== 'picture') { if (picture !== null) refuse('damaged'); return { name, base: file.base, look, picture: null }; }
  if (!hasExactly(picture, ['type', 'data']) || !PICTURE_TYPES.includes(picture.type) || typeof picture.data !== 'string' || picture.data.length % 4 || !BASE64.test(picture.data)) refuse('damaged');
  return { name, base: file.base, look, picture: { type: picture.type, data: picture.data } };
}
