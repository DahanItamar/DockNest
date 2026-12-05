import { readFileSync } from 'node:fs';

export function isWorker(cmdline) {
  const parts = cmdline.split('\0');
  return parts.some(part => /(^|\/)src\/worker\.js$/.test(part)) || (parts.includes('run') && parts.includes('worker'));
}

export function healthUrl(env = process.env) {
  const port = Number(env.PORT || 3000);
  const bound = env.HOST && !['0.0.0.0', '::', '[::]'].includes(env.HOST) ? env.HOST : '127.0.0.1';
  const host = bound.includes(':') && !bound.startsWith('[') ? `[${bound}]` : bound;
  return `http://${host}:${port}/healthz`;
}

async function main() {
  let cmdline = '';
  try { cmdline = readFileSync('/proc/1/cmdline', 'utf8'); } catch { cmdline = ''; }
  if (isWorker(cmdline)) return 0;
  const response = await fetch(healthUrl(), { signal: AbortSignal.timeout(4000) });
  return response.ok ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then(code => process.exit(code), () => process.exit(1));
}
