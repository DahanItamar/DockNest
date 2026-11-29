// Drops every trailing `character` in linear time. A regular expression such as /\/+$/ is quadratic in V8 on a long run of
// that character that does not end the text, so a large request body could hold the event loop for seconds.
export function trimTrailing(text, character) {
  const value = String(text);
  let end = value.length;
  while (end > 0 && value[end - 1] === character) end--;
  return value.slice(0, end);
}
