export const ACCENTS = Object.freeze([
  { id: 'teal', label: 'Teal' },
  { id: 'blue', label: 'Blue' },
  { id: 'indigo', label: 'Indigo' },
  { id: 'orange', label: 'Orange' },
  { id: 'pink', label: 'Pink' },
]);
export const DEFAULT_ACCENT = 'teal';
export const validAccent = value => (ACCENTS.some(accent => accent.id === value) ? value : DEFAULT_ACCENT);
export const ACCENT_KEY = 'docknest-accent';
export const accentKeyFor = id => (id ? ACCENT_KEY + ':user:' + id : ACCENT_KEY);
