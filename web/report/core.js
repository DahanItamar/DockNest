export const ISSUE_BASE = 'https://github.com/DahanItamar/DockNest/issues/new';
export const URL_LIMIT = 4000;
export const TEMPLATES = Object.freeze(['bug-report.yml', 'update-failure.yml', 'job-failure.yml', 'storage-failure.yml', 'server-connection.yml', 'self-backup-failure.yml', 'app-error.yml']);
export const TITLE = /^[A-Za-z0-9 .:()<>_-]{1,120}$/;

export function valid(rule, value) {
  if (typeof value !== 'string' || value === '') return false;
  if (Array.isArray(rule)) return rule.includes(value);
  if (rule instanceof RegExp) { const m = rule.exec(value); return !!m && m.index === 0 && m[0].length === value.length; }
  if (typeof rule === 'function') return rule(value) === true;
  return false;
}

export function buildIssueUrl(template, fields, allowList) {
  if (!TEMPLATES.includes(template)) throw new Error('Unknown report template');
  const url = new URL(ISSUE_BASE), params = url.searchParams, sent = [], dropped = [];
  params.set('template', template);
  for (const [name, value] of Object.entries(fields || {})) {
    if (value === undefined || value === null) continue;
    if (!Object.hasOwn(allowList || {}, name) || name === 'template' || !valid(allowList[name], value)) { dropped.push(name); continue; }
    params.set(name, value);
    sent.push([name, value]);
  }
  const href = url.toString();
  if (href.length > URL_LIMIT) throw Object.assign(new Error('Report URL too long'), { code: 'TOO_LONG', length: href.length });
  return { href, sent, dropped };
}
