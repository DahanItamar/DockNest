const REFUSED = new Set(['CommandRefused', 'RuntimeImageRefused', 'MountRefused']);
export const nothingSent = error => Boolean(error?.beforeCommand) || error?.remoteReported === undefined && Boolean(error?.level || error?.hostKeyRejected || error?.code === 'ECONNRESET' || Number.isInteger(error?.code) || REFUSED.has(error?.name));
