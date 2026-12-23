const channels = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
const linear = value => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const luminance = hex => { const [red, green, blue] = channels(hex).map(value => linear(value / 255)); return 0.2126 * red + 0.7152 * green + 0.0722 * blue; };
const mix = (from, to, share) => '#' + channels(from).map((value, at) => Math.round(value + (channels(to)[at] - value) * share).toString(16).padStart(2, '0')).join('').toUpperCase();
const LIGHT = Object.freeze({ page: '#EEF2F6', card: '#FFFFFF', text: '#364152', muted: '#4B5565', line: '#D5DBE5' });
const DARK = Object.freeze({ page: '#111927', card: '#1D2735', text: '#F8FAFC', muted: '#C5CEE0', line: '#364152' });

const MIN_CONTRAST = 4.5;
export function contrastRatio(one, other) {
  const [high, low] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}
const textOn = background => (contrastRatio('#FFFFFF', background) >= contrastRatio('#000000', background) ? '#FFFFFF' : '#000000');
function readableOn(color, towards, backgrounds) {
  for (let step = 0; step < 20; step++) {
    const candidate = mix(color, towards, step / 20);
    if (backgrounds.every(background => contrastRatio(candidate, background) >= MIN_CONTRAST)) return candidate;
  }
  return towards;
}
const TERMINAL = Object.freeze({ page: '#0D1117', card: '#161B22', text: '#E6EDF3', muted: '#9DA7B3', line: '#30363D' });
const inked = (page, text) => ({ page, card: page, text, muted: text, line: text, title: text, detail: text, button: text, buttonText: textOn(text) });
export function maintenancePalette(accent, template, scheme) {
  if (template === 'terminal') return { ...TERMINAL, title: TERMINAL.text, detail: readableOn(accent, '#FFFFFF', [TERMINAL.page, TERMINAL.card]), button: accent, buttonText: textOn(accent) };
  const dark = scheme === 'dark';
  if (template === 'bold' && !dark) return inked(accent, textOn(accent));
  const base = dark ? DARK : LIGHT, detail = readableOn(accent, dark ? '#FFFFFF' : '#000000', [base.page, base.card]);
  return { ...base, title: template === 'bold' ? detail : base.text, detail, button: accent, buttonText: textOn(accent) };
}

function shadedGradient(from, to) {
  const way = Array.from({ length: 65 }, (_, at) => mix(from, to, at / 64));
  const [light, dark] = [['#FFFFFF', '#000000'], ['#000000', '#FFFFFF']].map(([text, over]) => {
    let shade = 0;
    while (shade < 100 && !way.every(color => contrastRatio(text, mix(color, over, shade / 100)) >= MIN_CONTRAST + 0.05)) shade++;
    return { text, shade, from: mix(from, over, shade / 100), to: mix(to, over, shade / 100) };
  });
  return Object.freeze(light.shade <= dark.shade ? light : dark);
}
const KEPT_GRADIENTS = 200, gradients = new Map();
export function readableGradient(from, to) {
  const key = from + to;
  if (!gradients.has(key)) {
    if (gradients.size >= KEPT_GRADIENTS) gradients.clear();
    gradients.set(key, shadedGradient(from, to));
  }
  return gradients.get(key);
}
const CLEAR = 0.8;
export function lookPalette({ background, card }, accent, scheme) {
  const plain = maintenancePalette(accent, 'split', scheme);
  const page = {
    plain: () => plain,
    color: () => { const color = background.color === 'accent' ? accent : background.color; return inked(color, textOn(color)); },
    gradient: () => { const { from, text } = readableGradient(background.from, background.to); return inked(from, text); },
    picture: () => (background.shade === 'dark' ? inked(DARK.page, '#FFFFFF') : inked(LIGHT.page, '#000000')),
  }[background.type]();
  if (card === 'none') return { page, box: null };
  const behind = card === 'solid' ? [plain.card] : ['#000000', '#FFFFFF'].map(back => mix(back, plain.card, CLEAR));
  const surface = card === 'solid' ? plain.card : plain.card + Math.round(CLEAR * 255).toString(16).toUpperCase();
  return { page, box: { ...plain, detail: readableOn(accent, scheme === 'dark' ? '#FFFFFF' : '#000000', behind), behind, surface } };
}

export const cssVariables = (palette, scheme, plate) => `color-scheme:${scheme};--page:${palette.page};--card:${palette.card};--text:${palette.text};--muted:${palette.muted};--line:${palette.line};--title:${palette.title};--detail:${palette.detail};--button:${palette.button};--button-text:${palette.buttonText};--plate:${plate ?? 'transparent'};--plate-space:${plate ? '8px' : '0'}`;
