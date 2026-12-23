import { connect } from '../ssh.js';
import { startCommand } from '../ssh-command.js';
import { argvToCommand } from './command.js';
import { capabilityFacts, checkNas } from './readiness.js';
import { db } from '../db.js';
import { nasEnabled } from './gate.js';
import { bindNasGate } from './command.js';
bindNasGate(kind => nasEnabled(kind, db));

export function sshRunner(client, { timeoutMs = 15000, maxBytes = 1024 * 1024 } = {}) {
  return argv => new Promise((resolve, reject) => {
    startCommand(client, argvToCommand(argv), (error, stream) => {
      if (error) return reject(error);
      let stdout = '', done = false;
      const finish = result => { if (!done) { done = true; clearTimeout(timer); resolve(result); } };
      const timer = setTimeout(() => { try { stream.close(); } catch {  } finish({ code: 124, stdout: '' }); }, timeoutMs);
      stream.on('data', chunk => { stdout += chunk.toString(); if (stdout.length > maxBytes) { stdout = ''; try { stream.close(); } catch {  } finish({ code: 125, stdout: '' }); } });
      stream.stderr.on('data', () => {});
      stream.once('error', reject);
      stream.once('close', (code, signal) => {
        if (Number.isInteger(code) || signal) return finish({ code: Number.isInteger(code) ? code : 1, stdout });
        clearTimeout(timer); reject(new Error('The connection to the server was lost before the command finished.'));
      });
      stream.end();
    });
  });
}

export async function inspectNas(server, { synology = nasEnabled('synology', db), unraid = nasEnabled('unraid', db) } = {}) {
  const client = await connect(server);
  try {
    const result = await checkNas({ run: sshRunner(client), username: String(server.username), synology, unraid });
    return { ...result, facts: capabilityFacts(result) };
  } finally { client.end(); }
}
