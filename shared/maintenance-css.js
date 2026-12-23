const words = text => new Set(text.trim().split(/\s+/));
const PROPERTIES = words(`
  align-content align-items align-self animation animation-delay animation-direction animation-duration animation-fill-mode animation-iteration-count animation-name animation-play-state animation-timing-function aspect-ratio
  backdrop-filter backface-visibility background background-attachment background-blend-mode background-clip background-color background-image background-origin background-position background-repeat background-size
  border border-block border-block-end border-block-start border-bottom border-bottom-color border-bottom-left-radius border-bottom-right-radius border-bottom-style border-bottom-width border-collapse border-color border-inline border-inline-end border-inline-start border-left border-left-color border-left-style border-left-width border-radius border-right border-right-color border-right-style border-right-width border-spacing border-style border-top border-top-color border-top-left-radius border-top-right-radius border-top-style border-top-width border-width
  bottom box-shadow box-sizing caption-side clear clip-path color color-scheme column-count column-gap column-rule column-width columns content cursor direction display empty-cells filter flex flex-basis flex-direction flex-flow flex-grow flex-shrink flex-wrap float
  font font-family font-feature-settings font-kerning font-size font-size-adjust font-stretch font-style font-variant font-variant-caps font-variant-numeric font-weight gap grid grid-area grid-auto-columns grid-auto-flow grid-auto-rows grid-column grid-column-end grid-column-gap grid-column-start grid-gap grid-row grid-row-end grid-row-gap grid-row-start grid-template grid-template-areas grid-template-columns grid-template-rows
  height hyphens inline-size block-size inset inset-block inset-block-end inset-block-start inset-inline inset-inline-end inset-inline-start isolation justify-content justify-items justify-self left letter-spacing line-height list-style list-style-position list-style-type
  margin margin-block margin-block-end margin-block-start margin-bottom margin-inline margin-inline-end margin-inline-start margin-left margin-right margin-top max-block-size max-height max-inline-size max-width min-block-size min-height min-inline-size min-width mix-blend-mode object-fit object-position opacity order outline outline-color outline-offset outline-style outline-width overflow overflow-wrap overflow-x overflow-y
  padding padding-block padding-block-end padding-block-start padding-bottom padding-inline padding-inline-end padding-inline-start padding-left padding-right padding-top perspective perspective-origin place-content place-items place-self pointer-events position quotes right rotate row-gap scale tab-size table-layout text-align text-align-last text-decoration text-decoration-color text-decoration-line text-decoration-style text-decoration-thickness text-indent text-overflow text-rendering text-shadow text-transform text-underline-offset text-wrap
  top transform transform-box transform-origin transform-style transition transition-delay transition-duration transition-property transition-timing-function translate unicode-bidi vertical-align visibility white-space width word-break word-spacing word-wrap writing-mode z-index`);
const FUNCTIONS = words(`rgb rgba hsl hsla hwb lab lch oklab oklch color-mix calc min max clamp var minmax repeat fit-content
  linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient
  translate translatex translatey translatez translate3d scale scalex scaley scale3d rotate rotatex rotatey rotatez skew skewx skewy matrix perspective cubic-bezier steps
  blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia circle ellipse inset polygon`);
const PSEUDO = words('root hover focus focus-visible focus-within active link visited first-child last-child only-child first-of-type last-of-type only-of-type empty before after first-line first-letter marker selection');
const COUNTING = words('nth-child nth-last-child nth-of-type nth-last-of-type');
const VALUE_TOKEN = /\s+|"(?:(?!\/\*)[^"\\<\p{Cc}])*"|'(?:(?!\/\*)[^'\\<\p{Cc}])*'|#[0-9a-fA-F]{3,8}(?![\w-])|[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?(?:%|[a-zA-Z]{1,6})?|--[a-zA-Z0-9_-]+(?!\()|-?[a-zA-Z][a-zA-Z0-9_-]*\(?|[(),/*+-]/uy;
const SELECTOR_TOKEN = /\s*[>+~]\s*|\s+|\*|[a-zA-Z][a-zA-Z0-9]*|[.#]-?[a-zA-Z_][\w-]*|::?([a-zA-Z-]+)(?:\(\s*([^()]*?)\s*\))?/y;
const MEDIA_TOKEN = /\s+|,|(?:all|screen|print|and|not|only)(?![\w(-])|\(\s*(?:(?:min|max)-(?:width|height)\s*:\s*\d+(?:\.\d+)?(?:px|em|rem)|prefers-color-scheme\s*:\s*(?:light|dark)|prefers-reduced-motion\s*:\s*(?:reduce|no-preference)|orientation\s*:\s*(?:portrait|landscape)|hover\s*:\s*(?:hover|none)|pointer\s*:\s*(?:fine|coarse|none))\s*\)/y;
const NAME = /^[a-zA-Z][\w-]{0,60}$/, STOPS = /^(?:from|to|\d+(?:\.\d+)?%)$/;

function everyToken(text, pattern, accept) {
  let at = 0;
  while (at < text.length) {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (!match || accept(match) === false) return false;
    at = pattern.lastIndex;
  }
  return true;
}
const oneSpace = text => text.trim().replace(/\s+/g, ' ');
function cleanValue(text) {
  let depth = 0, clean = '';
  const valid = text.length <= 2000 && everyToken(text, VALUE_TOKEN, ([token]) => {
    if (token.endsWith('(')) { if (token !== '(' && !FUNCTIONS.has(token.slice(0, -1).toLowerCase())) return false; depth++; }
    if (/^url$/i.test(token) || (token === ')' && --depth < 0)) return false;
    clean += token.trim() ? token : ' ';
    return true;
  });
  return valid && depth === 0 && !clean.includes('/*') ? clean.trim() : '';
}
function cleanSelector(text) {
  let clean = '';
  const valid = text.length <= 500 && everyToken(text, SELECTOR_TOKEN, ([token, pseudo, count]) => {
    if (pseudo && !(count === undefined ? PSEUDO.has(pseudo.toLowerCase()) : COUNTING.has(pseudo.toLowerCase()) && /^(?:odd|even|[\dn+ -]{1,20})$/i.test(count))) return false;
    clean += /^\s*[>+~]\s*$/.test(token) ? ` ${token.trim()} ` : token.trim() ? oneSpace(token) : ' ';
    return true;
  });
  return valid ? clean.trim() : '';
}
function cleanMedia(text) {
  const wanted = oneSpace(text).toLowerCase();
  return wanted.length <= 300 && everyToken(wanted, MEDIA_TOKEN, () => true) ? wanted : '';
}

function pieces(text) {
  const found = [], closing = [];
  let start = 0, open = -1, quote = '';
  const add = (end, body = null) => { const head = text.slice(start, body === null ? end : open).trim(); if (head || body) found.push({ head, body }); start = end + 1; };
  for (let at = 0; at < text.length; at++) {
    const letter = text[at];
    if (letter === '\\') at++;
    else if (quote) { if (letter === quote || letter === '\n') quote = ''; }
    else if (letter === '"' || letter === "'") quote = letter;
    else if (letter === '(') closing.push(')');
    else if (letter === ')') { if (closing.at(-1) === ')') closing.pop(); }
    else if (letter === '{') { while (closing.at(-1) === ')') closing.pop(); if (!closing.length) open = at; closing.push('}'); }
    else if (letter === '}') { while (closing.at(-1) === ')') closing.pop(); if (closing.length) { closing.pop(); if (!closing.length) { add(at, text.slice(open + 1, at)); open = -1; } } else start = at + 1; }
    else if (letter === ';' && !closing.length) add(at);
  }
  if (open >= 0) { const end = text.length; add(end, text.slice(open + 1)); } else add(text.length);
  return found;
}
function declarationsOf(text, removed) {
  const kept = [];
  for (const { head, body } of pieces(text)) {
    const colon = head.indexOf(':'), property = head.slice(0, colon).trim(), name = property.startsWith('--') ? property : property.toLowerCase();
    const important = /\s*!\s*important$/i.exec(head), value = colon > 0 && body === null ? cleanValue(head.slice(colon + 1, important?.index)) : '';
    if (value && (PROPERTIES.has(name) || /^--[a-zA-Z0-9_-]{1,60}$/.test(name))) kept.push(`${name}:${value}${important && !/^(?:animation|transition)/.test(name) ? '!important' : ''}`);
    else removed('styles');
  }
  return kept.join(';');
}
export const cleanDeclarations = (text, removed) => declarationsOf(withoutComments(text), removed);
const withoutComments = text => text.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ').replace(/<!--|--!?>/g, ' ').replace(/\s+/g, space => (/[\n\r\f]/.test(space) ? '\n' : ' '));

function rulesOf(text, removed, inMedia) {
  const rules = [];
  for (const { head, body } of pieces(text)) {
    const [, at, rest] = /^@([\w-]+)\s*([\s\S]*)$/.exec(head) ?? [], kind = at?.toLowerCase();
    if (kind === 'charset') continue;
    if (kind === 'import') { removed('styleFiles'); continue; }
    if (kind === 'font-face') { removed('fonts'); continue; }
    if (kind === 'media' && !inMedia && body !== null) {
      const media = cleanMedia(rest), inside = rulesOf(body, removed, true);
      if (!media) removed('styles'); else if (inside.length) rules.push({ media, inside });
    } else if ((kind === 'keyframes' || kind === '-webkit-keyframes') && body !== null && NAME.test(rest.trim())) {
      const frames = pieces(body).map(frame => ({ stops: frame.head.toLowerCase().split(',').map(stop => stop.trim()), declarations: frame.body === null ? '' : declarationsOf(frame.body, removed) }));
      const kept = frames.filter(frame => frame.declarations && frame.stops.every(stop => STOPS.test(stop)));
      if (kept.length) rules.push({ keyframes: rest.trim(), frames: kept }); else removed('styles');
    } else if (at || head.startsWith('@') || body === null) removed('styles');
    else {
      const wanted = head.split(',').map(cleanSelector), selectors = wanted.filter(Boolean), declarations = declarationsOf(body, removed);
      if (selectors.length < wanted.length) removed('styles');
      if (selectors.length && declarations) rules.push({ selectors, declarations });
    }
  }
  return rules;
}
export const readCss = (text, removed = () => {}) => rulesOf(withoutComments(text), removed, false);

const ROOT = /^(html|:root)([^ ]*)(?: (?:> )?body(?![\w-])([^ ]*))?/i, BODY = /^body(?![\w-])/i;
function inside(selector, scope) {
  const root = ROOT.exec(selector);
  if (root && !/^[\w-]/.test(root[2])) return [scope + root[2] + (root[3] ?? '') + selector.slice(root[0].length)];
  if (BODY.test(selector)) return [scope + selector.slice(4)];
  return selector.startsWith('*') ? [scope + selector.slice(1), `${scope} ${selector}`] : [`${scope} ${selector}`];
}
export function writeCss(rules, scope = '') {
  return rules.map(rule => {
    if (rule.media) return `@media ${rule.media}{${writeCss(rule.inside, scope)}}`;
    if (rule.keyframes) return `@keyframes ${rule.keyframes}{${rule.frames.map(frame => `${frame.stops.join(',')}{${frame.declarations}}`).join('')}}`;
    return `${(scope ? rule.selectors.flatMap(selector => inside(selector, scope)) : rule.selectors).join(',')}{${rule.declarations}}`;
  }).join('\n');
}
