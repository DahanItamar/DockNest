import { cleanDeclarations, readCss, writeCss } from './maintenance-css.js';
import { MAINTENANCE_LIMITS } from './maintenance-design.js';

const words = text => new Set(text.trim().split(/\s+/));
export const HTML_LIMITS = Object.freeze({ fileBytes: 600 * 1024, marks: 20_000, pageBytes: 245_760, finishedBytes: 409_600, parts: 2000, levels: 30, pictures: 10 });
export const HTML_MESSAGES = Object.freeze({
  large: 'This file is too large. An HTML file has at most 600 KB.',
  page: 'This file is too large. A page has at most 240 KB after cleaning.',
  finished: 'This page is too large to publish with a logo and long texts. Shorten its styles or its text.',
  complex: 'This page is too complex. A page has at most 2,000 elements, 30 levels deep.',
  empty: 'Nothing is left of this page after cleaning.',
  other: 'This is not an HTML page.',
});
export class HtmlRefused extends Error {
  constructor(reason) { super(HTML_MESSAGES[reason]); this.reason = reason; this.status = ['large', 'page', 'finished'].includes(reason) ? 413 : 400; }
}
const refuse = reason => { throw new HtmlRefused(reason); };
const REMOVED = Object.freeze({
  scripts: ['script', 'scripts'], handlers: ['script on an element', 'scripts on elements'], redirects: ['redirect', 'redirects'], forms: ['form', 'forms'], fields: ['button or form field', 'buttons and form fields'], frames: ['embedded page', 'embedded pages'],
  links: ['link that is not allowed', 'links that are not allowed'], outsidePictures: ['outside picture', 'outside pictures'], pictures: ['picture that cannot be used', 'pictures that cannot be used'], drawings: ['SVG or canvas drawing', 'SVG or canvas drawings'], media: ['video or sound', 'videos or sounds'],
  styleFiles: ['outside style file', 'outside style files'], fonts: ['font', 'fonts'], styles: ['style setting', 'style settings'], comments: ['comment', 'comments'], elements: ['other element', 'other elements'], settings: ['other setting on elements', 'other settings on elements'],
});
export const removedLines = removed => Object.entries(REMOVED).filter(([kind]) => removed[kind]).map(([kind, [one, many]]) => `${removed[kind]} ${removed[kind] === 1 ? one : many}`);

const BLOCKS = words('address article aside blockquote dd div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table tbody td tfoot th thead tr caption ul');
const INLINE = words('a abbr b bdi br cite code del em i img ins kbd mark q s samp small span strong sub sup time u var wbr');
const HEADINGS = words('h1 h2 h3 h4 h5 h6'), VOID = words('br hr img wbr');
const PARENTS = Object.freeze({ li: words('ul ol'), dt: words('dl'), dd: words('dl'), caption: words('table'), thead: words('table'), tbody: words('table'), tfoot: words('table'), tr: words('thead tbody tfoot'), td: words('tr'), th: words('tr') });
const ONLY = Object.freeze({ table: words('caption thead tbody tfoot'), thead: words('tr'), tbody: words('tr'), tfoot: words('tr'), tr: words('td th') });
const WITH_CONTENT = Object.freeze({
  scripts: words('script'), frames: words('iframe frame frameset object embed applet portal fencedframe'), drawings: words('svg math canvas'), media: words('audio video track'),
  fields: words('input button select textarea label datalist output meter progress'), elements: words('template noscript noembed noframes xmp plaintext selectedcontent'), silent: words('title'),
});
const DROPPED = new Map(Object.entries(WITH_CONTENT).flatMap(([kind, tags]) => [...tags].map(tag => [tag, kind])));
const QUIET_SETTINGS = words('target rel loading decoding');
const PAGE_FIELDS = ['lang', 'dir', 'class', 'id', 'style', 'css', 'body'];
export const PLACEHOLDERS = Object.freeze(['title', 'message', 'business', 'logo', 'contact', 'retry']);
const PLACEHOLDER = /\{\{\s*(title|message|business|logo|contact|retry)\s*\}\}/g;
const PICTURE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const cleanText = text => text.toWellFormed().replace(/\r\n?/g, '\n').replace(/[\0-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
const escapeText = text => text.replace(/[&<>]/g, letter => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[letter]));
const escapeValue = text => escapeText(text).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const names = text => [...new Set(text.split(/\s+/))].filter(name => /^-?[a-zA-Z_][\w-]{0,80}$/.test(name) && !/^docknest/i.test(name)).slice(0, 50).join(' ');
function cleanLink(value) {
  const text = cleanText(value).trim();
  if (/^mailto:/i.test(text)) return /^mailto:[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9.-]{1,250}$/i.test(text) ? 'mailto:' + text.slice(7) : null;
  if (/^tel:/i.test(text)) return /^tel:[+*]?[0-9().-]{3,30}$/i.test(text) ? 'tel:' + text.slice(4) : null;
  if (text.length > 2000 || !/^https?:\/\/[^\s\\]+$/i.test(text) || !URL.canParse(text)) return null;
  const url = new URL(text);
  return url.username || url.password || !['http:', 'https:'].includes(url.protocol) ? null : url.href;
}
const SETTINGS = Object.freeze({
  class: names, id: value => names(value).split(' ')[0], title: value => cleanText(value).slice(0, 300), alt: value => cleanText(value).slice(0, 300), 'aria-label': value => cleanText(value).slice(0, 300),
  lang: value => (/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,3}$/.test(value) ? value : ''), dir: value => (/^(?:ltr|rtl|auto)$/i.test(value) ? value.toLowerCase() : ''), role: value => (/^[a-z]{1,20}$/.test(value) ? value : ''),
  'aria-hidden': value => (/^(?:true|false)$/.test(value) ? value : ''), width: value => (/^\d{1,4}%?$/.test(value) ? value : ''), height: value => (/^\d{1,4}%?$/.test(value) ? value : ''), colspan: value => (/^[1-9]\d?$/.test(value) ? value : ''), rowspan: value => (/^[1-9]\d?$/.test(value) ? value : ''),
});

function cleaner(cleanPicture) {
  const counts = {}, styles = [], used = { parts: 0, pictures: 0 };
  const removed = kind => { if (kind !== 'silent') counts[kind] = (counts[kind] ?? 0) + 1; };
  function settingsOf(tag, given) {
    const kept = {};
    for (const [key, text] of Object.entries(given)) {
      const name = key.toLowerCase();
      if (name.startsWith('on')) removed('handlers');
      else if (name === 'href' && tag === 'a') { const link = cleanLink(text); if (link) kept.href = link; else removed('links'); }
      else if (name === 'style') { const style = cleanDeclarations(text, removed); if (style) kept.style = style; }
      else if (tag === 'img' && (name === 'src' || name === 'srcset')) continue;
      else if (Object.hasOwn(SETTINGS, name)) { const clean = SETTINGS[name](text); if (clean || (name === 'alt' && tag === 'img')) kept[name] = clean; else if (text.trim()) removed('settings'); }
      else if (!QUIET_SETTINGS.has(name)) removed('settings');
    }
    return kept;
  }
  function pictureOf(source) {
    const text = typeof source === 'string' ? source.trim() : '';
    if (!/^data:/i.test(text)) { removed('outsidePictures'); return null; }
    const [, type, data] = PICTURE.exec(text.replace(/^data:image\/jpg;/i, 'data:image/jpeg;')) ?? [], clean = type && used.pictures++ < HTML_LIMITS.pictures ? cleanPicture(type, data) : null;
    if (!clean) removed('pictures');
    return clean;
  }
  function headPart(tag, settings) {
    if (tag === 'base' || (tag === 'meta' && /refresh/i.test(settings['http-equiv'] ?? ''))) removed('redirects');
    else if (tag === 'link') removed(/stylesheet/i.test(settings.rel ?? '') ? 'styleFiles' : 'elements');
  }
  function add(into, node) {
    if (typeof node !== 'string') into.push(node);
    else if (node && typeof into.at(-1) === 'string') into.push(into.pop() + node);
    else if (node) into.push(node);
  }
  function walk(nodes, into, place, depth) {
    if (!Array.isArray(nodes)) refuse('other');
    if (depth > 200) refuse('complex');
    for (const node of nodes) {
      if (typeof node === 'string') { if (!ONLY[place.parent]) add(into, cleanText(node)); continue; }
      if (!Array.isArray(node) || typeof node[0] !== 'string') refuse('other');
      const [name, given = {}, children = []] = node, tag = name.toLowerCase();
      if (tag === '#comment') { removed('comments'); continue; }
      if (!isObject(given) || Object.values(given).some(value => typeof value !== 'string')) refuse('other');
      if (tag === 'style') { const text = Array.isArray(children) ? children.filter(child => typeof child === 'string').join('') : ''; styles.push(given.media ? `@media ${given.media}{${text}}` : text); continue; }
      if (['base', 'meta', 'link'].includes(tag)) { headPart(tag, given); continue; }
      if (DROPPED.has(tag)) { removed(DROPPED.get(tag)); continue; }
      if (!BLOCKS.has(tag) && !INLINE.has(tag)) {
        if (!['html', 'head', 'body'].includes(tag)) removed(tag === 'form' ? 'forms' : 'elements');
        for (const key of Object.keys(given)) if (/^on/i.test(key)) removed('handlers');
        walk(children, into, place, depth + 1); continue;
      }
      if (ONLY[place.parent] && !ONLY[place.parent].has(tag)) { removed('elements'); continue; }
      const misplaced = (PARENTS[tag] && !PARENTS[tag].has(place.parent)) || (HEADINGS.has(tag) && place.heading);
      const wanted = tag === 'a' && place.link ? 'span' : misplaced ? 'div' : tag, kept = place.paragraph && BLOCKS.has(wanted) ? 'span' : wanted;
      if (++used.parts > HTML_LIMITS.parts || place.level >= HTML_LIMITS.levels) refuse('complex');
      const settings = settingsOf(kept, given);
      if (kept === 'img') { const src = pictureOf(given.src); if (src) into.push([kept, { src, ...settings }]); continue; }
      if (VOID.has(kept)) { into.push([kept, settings]); continue; }
      const content = [];
      walk(children, content, { parent: kept, level: place.level + 1, paragraph: place.paragraph || kept === 'p', heading: place.heading || HEADINGS.has(kept), link: place.link || kept === 'a' }, depth + 1);
      into.push([kept, settings, content]);
    }
  }
  return { counts, styles, removed, walk, settingsOf };
}
const TOP = Object.freeze({ parent: '', level: 0, paragraph: false, heading: false, link: false });
const hasContent = nodes => nodes.some(node => (typeof node === 'string' ? node.trim() : node[0] === 'img' || hasContent(node[2] ?? [])));
export function cleanHtmlPage(input, cleanPicture = (type, data) => `data:image/${type};base64,${data}`) {
  if (!isObject(input) || Object.keys(input).some(key => !PAGE_FIELDS.includes(key)) || PAGE_FIELDS.slice(0, -1).some(key => typeof (input[key] ?? '') !== 'string')) refuse('other');
  const { counts, styles, removed, walk, settingsOf } = cleaner(cleanPicture), body = [];
  walk(input.body, body, TOP, 0);
  const settings = settingsOf('div', Object.fromEntries(['lang', 'dir', 'class', 'id', 'style'].map(key => [key, input[key] ?? ''])));
  const sheet = [input.css ?? '', ...styles].join('\n'), css = sheet.length > HTML_LIMITS.fileBytes ? refuse('large') : writeCss(readCss(sheet, removed));
  const page = { lang: settings.lang ?? '', dir: ['ltr', 'rtl'].includes(settings.dir) ? settings.dir : '', class: settings.class ?? '', id: settings.id ?? '', style: settings.style ?? '', css, body };
  if (!hasContent(body)) refuse('empty');
  const size = new TextEncoder().encode(JSON.stringify(page)).length, written = new TextEncoder().encode(page.css + writeNodes(body)).length;
  if (Math.max(size, written) > HTML_LIMITS.pageBytes) refuse('page');
  const text = JSON.stringify(body);
  return { page, removed: counts, placeholders: PLACEHOLDERS.filter(name => new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}`).test(text)) };
}

const writeSettings = settings => Object.entries(settings).map(([name, value]) => ` ${name}="${escapeValue(value)}"`).join('');
function writeNodes(nodes, fill = escapeText, inLink = false) {
  return nodes.map(node => {
    if (typeof node === 'string') return fill(node, inLink);
    const [tag, settings, children] = node, linked = tag === 'a' && settings.href ? ' target="_blank" rel="noopener noreferrer"' : '';
    if (!children) return `<${tag}${writeSettings(settings)}>`;
    const inside = writeNodes(children, fill, inLink || tag === 'a');
    return `<${tag}${writeSettings(settings)}${linked}>${tag === 'pre' && inside.startsWith('\n') ? '\n' : ''}${inside}</${tag}>`;
  }).join('');
}
export function writeHtmlFile(page) {
  const { lang, dir, css, body, ...settings } = page, set = given => writeSettings(Object.fromEntries(Object.entries(given).filter(([, value]) => value)));
  return `<!doctype html>\n<html${set({ lang, dir })}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>\n${css}\n</style></head><body${set(settings)}>${writeNodes(body)}</body></html>`;
}

const MOST = Object.freeze({ title: 3, message: 2, business: 5, logo: 1, contact: 2, retry: 3 });
const FRAME_CSS = `html,body{margin:0}body{min-height:100vh;display:grid;grid-template:minmax(0,1fr) auto/minmax(0,1fr);background:#FFFFFF;color:#000000}
.docknest-frame{grid-row:1;display:grid;grid-template-columns:minmax(0,1fr);contain:layout paint;overflow-x:auto}
.docknest-notice{grid-row:2;position:sticky;bottom:0;z-index:2147483647;margin:0;padding:4px 12px;background:#FFFFFF;text-align:center;font:12px/1.5 Arial,sans-serif}
.docknest-link{color:#364152;text-decoration:none}.docknest-link:hover,.docknest-link:focus-visible{text-decoration:underline}
:where(.docknest-page){margin:8px}:where(.docknest-logo){max-width:220px;max-height:56px}
@media(prefers-reduced-motion:reduce){.docknest-frame *{animation:none!important;transition:none!important}}`;
const scoped = new WeakMap();
function scopedCss(page) {
  if (!scoped.has(page)) scoped.set(page, writeCss(readCss(page.css), '.docknest-page'));
  return scoped.get(page);
}
export function ownHtmlPage(page, { title, marker, policy, script, notice, fills }) {
  const left = { ...MOST };
  const fill = (text, inLink) => text.split(PLACEHOLDER).map((part, at) => (at % 2 ? (left[part]-- > 0 ? fills[part](inLink) : '') : escapeText(part))).join('');
  const settings = { ...(page.lang && { lang: page.lang }), class: `docknest-page ${page.class}`.trim(), ...(page.id && { id: page.id }), ...(page.style && { style: page.style }) };
  return `<!doctype html><html lang="${escapeValue(page.lang || 'en')}" dir="${page.dir || 'ltr'}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">${marker}<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeText(title)}</title>
<style>
${FRAME_CSS}
</style>
<style>
${scopedCss(page)}
</style>${script}</head><body>
<p class="docknest-notice" lang="en" dir="ltr">${notice}</p>
<div class="docknest-frame"><div${writeSettings(settings)}>${writeNodes(page.body, fill)}</div></div>
</body></html>`;
}
export function requirePublishable(page) {
  if (new TextEncoder().encode(ownHtmlPage(page, FULLEST)).length > HTML_LIMITS.finishedBytes) refuse('finished');
}
const room = size => 'x'.repeat(size), ROOM = Object.freeze({
  title: 7 * MAINTENANCE_LIMITS.title, message: 7 * MAINTENANCE_LIMITS.message, business: 7 * MAINTENANCE_LIMITS.businessName, logo: 137_000,
  contact: 7 * (MAINTENANCE_LIMITS.email + MAINTENANCE_LIMITS.phone + MAINTENANCE_LIMITS.statusUrl) + 1000, retry: 200,
});
const FULLEST = Object.freeze({ title: room(ROOM.title), marker: '', policy: '', script: room(2000), notice: '', fills: Object.fromEntries(Object.entries(ROOM).map(([name, size]) => [name, () => room(size)])) });
