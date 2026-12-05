import { db, id, audit, transaction } from '../db.js';
import { messageFor, templateFor, messageOf, plainTemplate, testMessage, ruleMatches, DEDUPE_MS, STATE_DEDUPE_MS, EVERY_CHANNEL_EVENTS } from './events.js';
import { enabledRules, getChannel, getCredential, nodeConnection, recordResult, recordCredentialTest, httpError } from './store.js';
import { getConnection, openSecret, recordConnectionSend, privateAllowed } from './connections.js';
import { provider } from './providers/index.js';
import { plainText } from './providers/common.js';
import { sendMail, SmtpError } from './smtp.js';
import { notify } from '../notifications/store.js';
import { outboundRequest, OutboundError, retryAfterMs, outboundLimits } from './outbound.js';

export const deliveryPolicy = Object.freeze({ attempts: 3, backoffMs: [60_000, 5 * 60_000], batch: 20, keepDays: 7, timeoutMs: outboundLimits.totalMs, responseBytes: outboundLimits.responseBytes, pendingCap: 50, maxAgeMs: 24 * 3600_000, rateLimit: 20, rateWindowMs: 10 * 60_000, retryAfterMs: 60_000 });
export const COLLAPSE_KEY = 'collapse:pending';
export const collapsedText = count => `${count} more ${count === 1 ? 'alert' : 'alerts'}. Open DockNest to see ${count === 1 ? 'it' : 'them'}.`;
export const alertHttp = { fetch: (url, init, guard) => outboundRequest(url, init, guard) };

async function boundedText(response) {
  const reader = response.body?.getReader?.();
  if (!reader) { try { return String(await response.text()).slice(0, deliveryPolicy.responseBytes); } catch { return ''; } }
  const parts = []; let size = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > deliveryPolicy.responseBytes) { await reader.cancel(); break; } parts.push(value); }
  return Buffer.concat(parts).toString('utf8');
}
export class DeliveryError extends Error { constructor(message, final = false, wait = null) { super(message); this.final = final; this.wait = wait; } }
const unreadable = () => new DeliveryError('The saved settings cannot be read. Enter them again.');
function valuesOf(connection) {
  const item = provider(connection.provider); if (!item) throw new DeliveryError('This channel type is not supported.');
  let secret, settings; try { secret = openSecret(connection); settings = JSON.parse(connection.settings); } catch { throw unreadable(); }
  const destination = item.settingsSchema.safeParse(settings); if (!destination.success) throw unreadable();
  if (item.id !== 'email') { const login = item.secretSchema.safeParse(secret); if (!login.success) throw unreadable(); secret = login.data; }
  return { item, secret, settings: destination.data };
}
export function guardFor(connection, item = provider(connection?.provider), values = {}) {
  const hosts = item?.target?.(values)?.hosts;
  return Array.isArray(hosts) ? { hosts, privateAllowed: false } : { hosts: null, privateAllowed: privateAllowed(connection) };
}
function urlOf(call, target) {
  if (typeof call.url === 'string') return call.url;
  if (typeof target?.base === 'string' && typeof call.path === 'string') return `${target.base}${call.path}`;
  throw unreadable();
}
async function request(item, call, target, guard, verifying = false) {
  let response, body = {}, text = '';
  const headers = { ...(call.headers ?? {}), ...(call.json ? { 'Content-Type': 'application/json' } : {}) };
  const url = urlOf(call, target);
  try { response = await alertHttp.fetch(url, { method: call.method, ...(Object.keys(headers).length ? { headers } : {}), ...(call.json ? { body: JSON.stringify(call.json) } : {}) }, guard); }
  catch (error) { throw new DeliveryError(error instanceof OutboundError && error.code === 'redirect' ? error.message : item.unreachable); }
  try { text = await boundedText(response); body = JSON.parse(text); } catch {  }
  const problem = item.explain(response.status, body ?? {}, { verifying, text: text.slice(0, 200) });
  if (response.status === 429) throw new DeliveryError(problem?.message ?? 'The service asked DockNest to slow down.', false, retryAfterMs(response, body ?? {}) ?? deliveryPolicy.retryAfterMs);
  if (problem) throw new DeliveryError(problem.message, problem.final);
  return { status: response.status };
}
const mailError = (error, item) => new DeliveryError(error instanceof SmtpError ? error.message : item.unreachable, error instanceof SmtpError && error.code === 'auth');
export async function sendWith(connection, input, subject) {
  const { item, secret, settings } = valuesOf(connection), message = typeof input === 'string' ? { ...plainTemplate(input), ...(subject ? { title: subject } : {}) } : input;
  if (item.id === 'email') {
    const head = String(message.title || 'DockNest alert').replace(/[\r\n]+/g, ' ').slice(0, 100);
    try { await sendMail({ ...secret, to: settings.to }, { subject: `${settings.subjectPrefix ? settings.subjectPrefix + ' ' : ''}${head}`, text: plainText(message, { title: false }) || head }, { privateOk: connection.private_ok === 1 }); }
    catch (error) { throw mailError(error, item); }
    return;
  }
  const values = { ...secret, ...settings };
  return request(item, item.format(message, values), item.target(values), guardFor(connection, item, values));
}
export async function sendThrough(row, message, subject) {
  const connection = nodeConnection(row); if (!connection) throw new DeliveryError('Needs a credential. Choose one for this node.');
  return sendWith(connection, message, subject);
}
export async function verifyCredential(credentialId, actor) {
  const credential = getCredential(credentialId); if (!credential) throw httpError(404, 'This credential does not exist.');
  try {
    const item = provider(credential.rows[0].provider);
    const secret = (() => { try { return openSecret(credential); } catch { throw unreadable(); } })();
    if (item.id === 'telegram') await request(item, item.verify(secret), item.target(secret), guardFor(credential.rows[0], item, secret), true);
    else { try { await sendMail(secret, null, { privateOk: credential.rows[0].private_ok === 1 }); } catch (error) { throw mailError(error, item); } }
  } catch (error) { recordCredentialTest(credentialId, false, error instanceof DeliveryError ? error.message : 'The check failed.'); audit(actor, 'alert.credential.test', credentialId, { kind: credential.kind, ok: false }); throw httpError(502, error instanceof DeliveryError ? error.message : 'The check failed.'); }
  recordCredentialTest(credentialId, true); audit(actor, 'alert.credential.test', credentialId, { kind: credential.kind, ok: true });
  return { verified: true };
}
export async function sendTest(channelId, actor) {
  const row = getChannel(channelId); if (!row) throw httpError(404, 'This channel does not exist.');
  try { await sendThrough(row, testMessage()); }
  catch (error) { recordResult(channelId, false, error instanceof DeliveryError ? error.message : null); audit(actor, 'alert.channel.test', channelId, { kind: row.provider, ok: false }); throw httpError(502, error instanceof DeliveryError ? error.message : 'The test message could not be sent.'); }
  recordResult(channelId, true); audit(actor, 'alert.channel.test', channelId, { kind: row.provider, ok: true });
  return { sent: true };
}

export function emit(event, { at = Date.now() } = {}) {
  const stamped = { ...event, at: event.at ?? new Date(at).toISOString() }, text = messageFor(stamped), template = templateFor(stamped); if (!text || !template) return 0;
  const payload = JSON.stringify(template);
  notify(stamped, { at });
  const targets = new Map();
  const nodes = EVERY_CHANNEL_EVENTS.includes(event.type) ? db.prepare('SELECT id FROM alert_nodes ORDER BY created_at,id').all().map(node => node.id) : enabledRules().filter(rule => ruleMatches(rule, event)).map(rule => rule.node_id);
  for (const nodeId of nodes) {
    const node = db.prepare('SELECT connection_id FROM alert_nodes WHERE id=?').get(nodeId);
    if (node?.connection_id && !targets.has(node.connection_id)) targets.set(node.connection_id, nodeId);
  }
  const window = STATE_DEDUPE_MS[event.type] ?? DEDUPE_MS, key = `${event.type}:${event.key}`.slice(0, 200), created = new Date(at).toISOString();
  let queued = 0;
  for (const [connectionId, nodeId] of targets) {
    const since = event.key.startsWith('occ:') ? '0' : new Date(at - window).toISOString();
    if (db.prepare('SELECT 1 FROM alert_outbox WHERE connection_id=? AND dedupe_key=? AND created_at>=?').get(connectionId, key, since)) continue;
    const pending = db.prepare("SELECT COUNT(*) AS n FROM alert_outbox WHERE connection_id=? AND status='pending' AND dedupe_key<>?").get(connectionId, COLLAPSE_KEY).n;
    if (pending >= deliveryPolicy.pendingCap) { fold(connectionId, nodeId, event.type, key, text, at); queued++; continue; }
    db.prepare("INSERT INTO alert_outbox(id,connection_id,node_id,event,dedupe_key,message,payload,status,attempts,next_attempt_at,expires_at,created_at) VALUES(?,?,?,?,?,?,?,'pending',0,?,?,?)").run(id(), connectionId, nodeId, event.type, key, text, payload, at, at + deliveryPolicy.maxAgeMs, created);
    queued++;
  }
  return queued;
}
function fold(connectionId, nodeId, type, key, text, at) {
  const item = db.prepare("SELECT id,payload FROM alert_outbox WHERE connection_id=? AND status='pending' AND dedupe_key=?").get(connectionId, COLLAPSE_KEY);
  let count = 1; try { count = (JSON.parse(item?.payload ?? '{}').collapsed ?? 0) + 1; } catch {  }
  const created = new Date(at).toISOString(), collapseId = item?.id ?? id();
  if (item) db.prepare('UPDATE alert_outbox SET message=?,payload=? WHERE id=?').run(collapsedText(count), JSON.stringify({ collapsed: count }), item.id);
  else db.prepare("INSERT INTO alert_outbox(id,connection_id,node_id,event,dedupe_key,message,payload,status,attempts,next_attempt_at,expires_at,created_at) VALUES(?,?,?,'alerts.collapsed',?,?,?,'pending',0,?,?,?)").run(collapseId, connectionId, nodeId, COLLAPSE_KEY, collapsedText(count), JSON.stringify({ collapsed: count }), at, at + deliveryPolicy.maxAgeMs, created);
  db.prepare("INSERT INTO alert_outbox(id,connection_id,node_id,event,dedupe_key,message,payload,status,attempts,next_attempt_at,expires_at,created_at,finished_at) VALUES(?,?,?,?,?,?,?,'sent',0,?,?,?,?)").run(id(), connectionId, nodeId, type, key, text, JSON.stringify({ foldedInto: collapseId }), at, at + deliveryPolicy.maxAgeMs, created, created);
}

function rateLimited(connectionId, at) {
  const row = db.prepare("SELECT COUNT(*) AS n, MIN(finished_at) AS first FROM alert_outbox WHERE connection_id=? AND status='sent' AND attempts>0 AND finished_at>?").get(connectionId, new Date(at - deliveryPolicy.rateWindowMs).toISOString());
  return row.n >= deliveryPolicy.rateLimit ? Date.parse(row.first) + deliveryPolicy.rateWindowMs : null;
}
function markSent(item, attempts, finished, at) {
  const changes = db.prepare("UPDATE alert_outbox SET status='sent',attempts=?,finished_at=? WHERE id=? AND status='pending' AND message IS ? AND payload IS ?").run(attempts, finished, item.id, item.message, item.payload).changes;
  if (changes || item.dedupe_key !== COLLAPSE_KEY) return;
  transaction(() => {
    const now = db.prepare("SELECT payload FROM alert_outbox WHERE id=? AND status='pending'").get(item.id); if (!now) return;
    const count = payload => { try { return Number(JSON.parse(payload ?? '{}').collapsed) || 0; } catch { return 0; } };
    const rest = count(now.payload) - count(item.payload);
    if (rest <= 0) db.prepare("UPDATE alert_outbox SET status='sent',attempts=?,finished_at=? WHERE id=?").run(attempts, finished, item.id);
    else db.prepare('UPDATE alert_outbox SET message=?,payload=?,attempts=0,next_attempt_at=? WHERE id=?').run(collapsedText(rest), JSON.stringify({ collapsed: rest }), at, item.id);
  });
}

let draining = false;
export async function deliverDue({ at = Date.now() } = {}) {
  if (draining) return 0;
  draining = true; let sent = 0;
  try {
    const finished = new Date(at).toISOString();
    db.prepare("UPDATE alert_outbox SET status='failed',finished_at=? WHERE status='pending' AND expires_at<=?").run(finished, at);
    const due = db.prepare("SELECT * FROM alert_outbox WHERE status='pending' AND next_attempt_at<=? ORDER BY next_attempt_at,created_at LIMIT ?").all(at, deliveryPolicy.batch);
    const held = new Set();
    for (const item of due) {
      if (held.has(item.connection_id)) continue;
      const connection = getConnection(item.connection_id), attempts = item.attempts + 1;
      if (!connection || !db.prepare('SELECT 1 FROM alert_nodes WHERE connection_id=? LIMIT 1').get(item.connection_id)) { db.prepare("UPDATE alert_outbox SET status='failed',finished_at=? WHERE id=?").run(finished, item.id); continue; }
      const opens = rateLimited(item.connection_id, at);
      if (opens !== null) { db.prepare("UPDATE alert_outbox SET next_attempt_at=? WHERE connection_id=? AND status='pending' AND next_attempt_at<?").run(opens, item.connection_id, opens); held.add(item.connection_id); continue; }
      let error = null;
      try { await sendWith(connection, messageOf(item)); } catch (caught) { error = caught instanceof DeliveryError ? caught : new DeliveryError('The message could not be sent.'); }
      if (!error) { markSent(item, attempts, finished, at); recordConnectionSend(item.connection_id, true); sent++; continue; }
      recordConnectionSend(item.connection_id, false, error.message);
      if (error.wait !== null) { const next = at + error.wait; db.prepare("UPDATE alert_outbox SET next_attempt_at=? WHERE connection_id=? AND status='pending' AND next_attempt_at<?").run(next, item.connection_id, next); held.add(item.connection_id); continue; }
      if (error.final || attempts >= deliveryPolicy.attempts) db.prepare("UPDATE alert_outbox SET status='failed',attempts=?,finished_at=? WHERE id=?").run(attempts, finished, item.id);
      else db.prepare('UPDATE alert_outbox SET attempts=?,next_attempt_at=? WHERE id=?').run(attempts, at + deliveryPolicy.backoffMs[attempts - 1], item.id);
    }
    db.prepare("DELETE FROM alert_outbox WHERE status<>'pending' AND finished_at<?").run(new Date(at - deliveryPolicy.keepDays * 86400_000).toISOString());
  } finally { draining = false; }
  return sent;
}
