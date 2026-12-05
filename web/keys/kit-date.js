const NOT_FOUND = new Set(['no_kit', 'unreadable', 'no_passphrase', 'error']);
export const kitDateOf = last => {
  if (!last?.kitDate) return null;
  if (last.result === 'failed' && (!last.reason || NOT_FOUND.has(last.reason))) return null;
  return last.kitDate;
};
