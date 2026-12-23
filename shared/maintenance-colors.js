const channels = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
const linear = value => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const luminance = hex => { const [red, green, blue] = channels(hex).map(value => linear(value / 255)); return 0.2126 * red + 0.7152 * green + 0.0722 * blue; };
const mix = (from, to, share) => '#' + channels(from).map((value, at) => Math.round(value + (channels(to)[at] - value) * share).toString(16).padStart(2, '0')).join('').toUpperCase();
const LIGHT = Object.freeze({ page: '#EEF2F6', card: '#FFFFFF', text: '#364152', muted: '#4B5565', line: '#D5DBE5' });
const DARK = Object.freeze({ page: '#111927', card: '#1D2735', text: '#F8FAFC', muted: '#C5CEE0', line: '#364152' });

export const MIN_CONTRAST = 4.5;
export function contrastRatio(one, other) {
  const [high, low] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}
export const textOn = background => (contrastRatio('#FFFFFF', background) >= contrastRatio('#000000', background) ? '#FFFFFF' : '#000000');
export function readableOn(color, towards, backgrounds) {
  for (let step = 0; step < 20; step++) {
    const candidate = mix(color, towards, step / 20);
    if (backgrounds.every(background => contrastRatio(candidate, background) >= MIN_CONTRAST)) return candidate;
  }
  return towards;
}
export function maintenancePalette(accent, template, scheme) {
  const dark = scheme === 'dark';
  if (template === 'bold' && !dark) {
    const text = textOn(accent);
    return { page: accent, card: accent, text, muted: text, line: text, title: text, detail: text, button: text, buttonText: textOn(text) };
  }
  const base = dark ? DARK : LIGHT, detail = readableOn(accent, dark ? '#FFFFFF' : '#000000', [base.page, base.card]);
  return { ...base, title: template === 'bold' ? detail : base.text, detail, button: accent, buttonText: textOn(accent) };
}
