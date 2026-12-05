export function trimTrailing(text, character) {
  const value = String(text);
  let end = value.length;
  while (end > 0 && value[end - 1] === character) end--;
  return value.slice(0, end);
}
