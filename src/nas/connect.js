import { identityFor, CommandRefused } from './command.js';
import { gateInfo } from './gate.js';
import { capabilityFacts, SUDO_FIX, withoutNasFacts } from './readiness.js';

export class ConnectRefused extends Error { constructor(message, fix = null) { super(message); this.name = 'ConnectRefused'; this.status = 409; this.fix = fix; } }
export const NOT_ROOT_MESSAGE = 'SSH connected, but this backup engine requires a root SSH account to preserve volume ownership. Run the setup command as root and connect using root.';
const NOT_NAS_MESSAGE = 'SSH connected as a user that is not root. A non-root account is only supported on a TrueNAS system with passwordless sudo. ' + 'Run the setup command as root and connect using root.';

const refusal = result => {
  const failed = result?.checks?.find(check => check.status === 'fail');
  const text = failed ? (failed.fix && !String(failed.message).includes(failed.fix) ? `${failed.message} ${failed.fix}` : failed.message) : 'This NAS is not ready.';
  return new ConnectRefused(text, failed?.fix ?? SUDO_FIX);
};

export async function connectCapabilities(server, { inspect, test }) {
  const root = String(server.username) === 'root';
  let facts = {};
  let readiness = null;
  try {
    readiness = await inspect(server);
  } catch (error) {
    if (!root) throw error;
  }
  if (!root) {
    if (!readiness?.nas) throw new ConnectRefused(readiness?.gatedOff ? `${NOT_NAS_MESSAGE} ${gateInfo(readiness.gatedOff)}` : NOT_NAS_MESSAGE);
    if (readiness.identity !== 'sudo' || !readiness.ready) throw refusal(readiness);
  }
  if (readiness?.nas && readiness.ready) facts = readiness.facts ?? capabilityFacts(readiness);
  const probe = { ...server, capabilities: JSON.stringify(facts) };
  if (!root && identityFor(probe).identity !== 'sudo') throw new ConnectRefused(NOT_NAS_MESSAGE);
  let capabilities;
  try { capabilities = await test(probe); } catch (error) {
    if (error instanceof CommandRefused) throw new ConnectRefused('This NAS needs the DockNest helper runtime image, which this DockNest build does not include.', 'Update DockNest to a release that includes the helper runtime, or install Python 3.9 or newer on the NAS.');
    throw error;
  }
  if (capabilities?.uid !== 0) throw new ConnectRefused(NOT_ROOT_MESSAGE);
  return { ...withoutNasFacts(capabilities), ...facts };
}
