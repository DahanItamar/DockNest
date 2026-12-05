import { helperCommand, identityFor, CommandRefused } from './command.js';

export function prepareHelper(server, request, options = {}) {
  const { identity, runtime, nasKind } = identityFor(server);
  const operation = typeof request?.operation === 'string' && /^[a-z][a-z0-9-]{0,48}$/.test(request.operation) ? request.operation : null;
  if (runtime === 'container' && !Array.isArray(options.runtimeMounts)) throw new CommandRefused('This call did not say which folders the helper runtime needs.');
  const imageId = typeof options.runtimeImageId === 'string' ? options.runtimeImageId : undefined;
  const command = helperCommand({ identity, runtime, operation, mounts: options.runtimeMounts ?? [], nasKind, ...(imageId ? { imageId } : {}) });
  return { command, identity, runtime, operation };
}

let sink = null;
export const setSudoAuditSink = fn => { sink = fn; };
export async function auditSudo(server, prepared, result) {
  if (prepared.identity !== 'sudo') return;
  const entry = { operation: prepared.operation ?? 'unknown', runtime: prepared.runtime, result: result === 'ok' ? 'ok' : 'failed' };
  try {
    if (sink) return await sink(server?.id ?? null, entry);
    const { audit } = await import('../db.js');
    audit('system', 'nas.sudo-run', server?.id ?? null, entry);
  } catch {  }
}
