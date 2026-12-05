import { z } from 'zod';
import { isIP } from 'node:net';
import { classify, nameRefused } from '../addresses.js';

export const freeze = Object.freeze;
export const field = value => Object.freeze(value);

export const BIDI_CONTROLS = /[\u202a-\u202e\u2066-\u2069]/g;
export const line = (value, fallback = '') => String(value ?? '').replace(BIDI_CONTROLS, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim() || fallback;
const ELLIPSIS = '\u2026';
export function cut(text, limit) {
  const value = String(text ?? ''); if (value.length <= limit) return value;
  let out = '';
  for (const char of value) { if (out.length + char.length > limit - 1) break; out += char; }
  return `${out.trimEnd()}${ELLIPSIS}`;
}
export function cutBytes(text, limit) {
  const value = String(text ?? ''); if (Buffer.byteLength(value) <= limit) return value;
  let out = '', size = 0;
  for (const char of value) { const bytes = Buffer.byteLength(char); if (size + bytes > limit - 3) break; out += char; size += bytes; }
  return `${out.trimEnd()}${ELLIPSIS}`;
}
export const URGENT_EVENTS = freeze(['backup.failed', 'server.unreachable', 'server.disk_low', 'restore_test.failed', 'restore_test.couldnt_run']);
export const urgent = message => URGENT_EVENTS.includes(message?.event);

export function parts(message) {
  const site = line(message?.site), server = line(message?.server), time = line(message?.time), url = typeof message?.url === 'string' && /^https?:\/\/\S+$/.test(message.url) ? message.url : '';
  const where = site && server ? `${site} on ${server}` : site || server;
  return { title: line(message?.title, 'DockNest alert'), where: where && time ? `${where} at ${time}` : where, reason: line(message?.reason), url, event: line(message?.event), at: line(message?.at) };
}
export function plainText(message, { title = true, link = 'Open the job' } = {}) {
  if (message?.event === 'plain' && message.text) return line(message.text);
  const { title: head, where, reason, url } = parts(message);
  return [title ? head : '', where, reason, url && link ? `${link}: ${url}` : ''].filter(Boolean).join('\n');
}
export function plainLine(message) {
  const { title, where, reason } = parts(message);
  return `${title}${where ? `: ${where}` : ''}${reason ? `${where ? '. ' : ': '}${reason}` : ''}`.replace(/\.\.+$/, '.');
}

export const slackEscape = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const htmlEscape = text => slackEscape(text).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const noMention = text => String(text).replace(/@/g, '@\u200b');
export const markdownEscape = text => noMention(String(text).replace(/[\\`*_[\]()#<>~|]/g, "\\$&").replace(/^([-+])/gm, "\\$1").replace(/^(\d+)\.(?= |$)/gm, "$1\\."));

export const ok = status => status >= 200 && status < 300;
export function failure(label, status, { login = [401, 403], gone = [404, 410], loginText, goneText, otherText } = {}) {
  if (ok(status)) return null;
  if (status === 429) return { message: `${label} asked DockNest to slow down.`, final: false };
  if (login.includes(status)) return { message: loginText ?? `${label} does not accept this login.`, final: true };
  if (gone.includes(status)) return { message: goneText ?? `${label} could not find the destination. Check the address.`, final: true };
  if (status >= 400 && status < 500 && status !== 408) return { message: otherText ?? `${label} refused the message.`, final: true };
  return { message: `${label} is not answering right now.`, final: false };
}

export function hostProblem(host) {
  const name = String(host ?? '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!name) return 'Enter a server address.';
  if (name.endsWith('.')) return 'Remove the dot at the end of the server name.';
  if (nameRefused(name)) return 'DockNest does not send to this address.';
  if (isIP(name) && classify(name) === 'refused') return 'DockNest does not send to this address.';
  return null;
}
export function readUrl(value, { allowHttp = false, label = 'address' } = {}) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 2048) return { problem: `Enter the ${label}.` };
  let url; try { url = new URL(text); } catch { return { problem: `Enter the full ${label}, starting with https://.` }; }
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) return { problem: `The ${label} must start with https://.` };
  if (url.username || url.password) return { problem: `The ${label} must not contain a user name or password.` };
  if (text.includes('#') || url.hash) return { problem: `The ${label} must not contain a # part.` };
  const problem = hostProblem(url.hostname); if (problem) return { problem };
  return { url };
}
export const urlField = ({ label = 'address', allowHttp = false, check = () => null, keep = url => url.href } = {}) => z.string().max(2048).transform((value, ctx) => {
  const read = readUrl(value, { allowHttp, label });
  const problem = read.problem ?? check(read.url);
  if (problem) { ctx.issues.push({ code: 'custom', message: problem, input: value }); return z.NEVER; }
  return keep(read.url);
});
export const serverUrl = label => urlField({
  label, allowHttp: true,
  check: url => (url.search ? `The ${label} must not contain a ? part.` : null),
  keep: url => `${url.origin}${url.pathname.replace(/\/+$/, '')}`,
});
export const topicName = z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Use letters, digits, - and _ only (up to 64).');
