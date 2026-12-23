import { cleanLine, cleanBlock } from './plain-text.js';

export const MAINTENANCE_GALLERY = Object.freeze([
  ['business', 'Notice', 'A card and a contact box'], ['bold', 'Poster', 'Huge words on your color'], ['centered', 'Door sign', 'A sign hung on the door'], ['letter', 'Letter', 'A short note from you'],
  ['status', 'Status board', 'What is paused'], ['terminal', 'Terminal', 'For developer tools'], ['split', 'Split', 'Words beside a drawing'], ['minimal', 'Quiet', 'Only your words'],
].map(([id, name, note]) => Object.freeze({ id, name, note })));
export const MAINTENANCE_THEMES = Object.freeze(MAINTENANCE_GALLERY.map(theme => theme.id));
export const MAINTENANCE_LIMITS = Object.freeze({ title: 150, message: 1000, lines: 20, businessName: 80, email: 254, phone: 40, statusUrl: 300 });
export const maintenanceDefaultText = Object.freeze({
  en: Object.freeze({ title: "We'll be back soon", message: "We're doing some maintenance. Please check back shortly." }),
  he: Object.freeze({ title: 'נחזור בקרוב', message: 'האתר נמצא כרגע בתחזוקה. אפשר לנסות שוב בעוד זמן קצר.' }),
});
export const maintenanceDefaults = Object.freeze({ ...maintenanceDefaultText.en, color: '#5E35B1', template: 'split', custom: null, mode: 'light', typeScale: 'balanced', language: 'auto', businessName: '', logo: null, logoPlate: 'auto', email: '', phone: '', statusUrl: '' });
export const MAINTENANCE_CHOICES = Object.freeze({ template: MAINTENANCE_THEMES, mode: ['light', 'dark', 'auto'], typeScale: ['balanced', 'bold'], language: ['auto', 'en', 'he'], logoPlate: ['auto', 'light', 'dark'] });
const LAYOUT_THEMES = Object.freeze({ studio: 'split', editorial: 'centered', compact: 'minimal' });
const THEME_LAYOUTS = Object.freeze({ split: 'studio', centered: 'editorial' });

const keepJoinedEmoji = clean => text => String(text ?? '').split(/(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic})/u).map(clean).join('\u200D');
export const maintenanceLine = keepJoinedEmoji(cleanLine);
export const maintenanceBlock = keepJoinedEmoji(cleanBlock);
const cut = (text, max) => text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '').trimEnd();

const EMAIL = /^[A-Za-z0-9._+-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.){1,8}[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])$/;
const PUBLIC_HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,8}[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/;
const PRIVATE_SUFFIX = /\.(?:localhost|local|localdomain|internal|lan|home|corp|arpa)$/;
export function maintenanceEmail(value) {
  const text = maintenanceLine(value);
  return !text || (text.length <= MAINTENANCE_LIMITS.email && EMAIL.test(text)) ? text : null;
}
export function maintenancePhone(value) {
  const text = maintenanceLine(value);
  if (!text || /^\*[0-9]{3,6}$/.test(text)) return text;
  const digits = text.replace(/[^0-9]/g, '').length;
  return text.length <= MAINTENANCE_LIMITS.phone && /^[(]?[+]?[0-9 ().-]+$/.test(text) && digits >= 3 && digits <= 15 ? text : null;
}
export function maintenanceStatusUrl(value) {
  const text = maintenanceLine(value);
  if (!text) return '';
  if (text.length > MAINTENANCE_LIMITS.statusUrl || !/^https:\/\/[^\s\\]+$/i.test(text) || !URL.canParse(text)) return null;
  const url = new URL(text), host = url.hostname;
  if (url.username || url.password || host.length > 253 || !PUBLIC_HOST.test(host) || PRIVATE_SUFFIX.test(host)) return null;
  return url.href.length <= MAINTENANCE_LIMITS.statusUrl ? url.href : null;
}

export const CUSTOM_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const onlyText = value => (typeof value === 'string' ? value : '');
export function maintenanceDesign(value) {
  const source = isObject(value) ? value : {}, d = maintenanceDefaults;
  const given = { template: Object.hasOwn(LAYOUT_THEMES, onlyText(source.layout)) ? LAYOUT_THEMES[source.layout] : undefined, ...source, ...(isObject(source.v2) ? source.v2 : {}) };
  const text = (field, clean, max) => (typeof source[field] === 'string' && cut(clean(source[field]), max)) || d[field];
  const choice = field => (MAINTENANCE_CHOICES[field].includes(given[field]) ? given[field] : d[field]);
  return {
    title: text('title', maintenanceLine, MAINTENANCE_LIMITS.title), message: text('message', maintenanceBlock, MAINTENANCE_LIMITS.message),
    color: /^#[0-9a-f]{6}$/i.test(onlyText(source.color)) ? source.color.toUpperCase() : d.color,
    template: choice('template'), custom: CUSTOM_ID.test(onlyText(given.custom)) ? given.custom : null, mode: choice('mode'), typeScale: choice('typeScale'), language: choice('language'),
    businessName: cut(maintenanceLine(onlyText(given.businessName)), MAINTENANCE_LIMITS.businessName),
    logo: /^[0-9a-f]{64}$/.test(onlyText(given.logo)) ? given.logo : null, logoPlate: choice('logoPlate'),
    email: maintenanceEmail(onlyText(given.email)) ?? '', phone: maintenancePhone(onlyText(given.phone)) ?? '', statusUrl: maintenanceStatusUrl(onlyText(given.statusUrl)) ?? '',
  };
}
export function normalizeMaintenance(value) {
  const { title, message, color, template, typeScale } = maintenanceDesign(value);
  return { title, message, color, layout: THEME_LAYOUTS[template] ?? 'compact', theme: 'light', typeScale: template === 'bold' ? 'bold' : typeScale };
}
export function storedMaintenance(design) {
  const { title: _title, message: _message, color: _color, ...v2 } = design;
  return { ...normalizeMaintenance(design), v2 };
}

const legacyDefaults = normalizeMaintenance(maintenanceDefaults);
export const maintenancePresets = [
  { name: 'Studio pause', description: 'A website scene with a clear, welcoming message.', settings: legacyDefaults },
  { name: 'Editorial', description: 'Centered typography and a quieter visual composition.', settings: { ...legacyDefaults, title: 'Good things take a moment.', message: 'This site is receiving some care. We will be back shortly. Thank you for your patience.', layout: 'editorial' } },
  { name: 'Essential', description: 'A focused message with the fewest distractions.', settings: { ...legacyDefaults, title: "We'll be right back.", message: 'This site is briefly unavailable. Please check back shortly.', layout: 'compact' } },
];
