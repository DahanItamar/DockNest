const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u206f\ufeff]/g;
const SPACES = /\s+/g;

export const codePoints = text => [...String(text)].length;
export const cleanLine = text => String(text ?? '').replace(HIDDEN, ' ').replace(SPACES, ' ').trim();
export const cleanBlock = text => String(text ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u206f\ufeff]/g, '').replace(/[ ]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
export function shortText(text, max) {
  const value = cleanLine(text), points = [...value];
  if (points.length <= max) return value;
  const cut = points.slice(0, max + 1).join(''), space = cut.lastIndexOf(' ');
  return (space > 0 ? cut.slice(0, space) : points.slice(0, max).join('')).replace(/[\s.,;:]+$/, '') + '…';
}
export const looksLikeKey = text => /-----BEGIN[\sA-Z0-9]*PRIVATE\s+KEY(\s+BLOCK)?-----/i.test(String(text ?? ''));
