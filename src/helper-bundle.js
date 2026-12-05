import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HELPER_MODULES = Object.freeze(['common', 'runtime', 'guides', 'paths', 'keys', 'engine_base', 'engine_postgres', 'engine_mysql',
  'engine_redis', 'engine_mongo', 'databases', 'dumps', 'backup', 'incremental', 'net',
  'maintenance', 'discovery', 'runspec', 'restore_gaps', 'restore', 'nas', 'staging', 'stage_io', 'move', 'routing', 'install', 'restore_test', 'cleanup', 'edit', 'heal', 'launch', '__main__']);
const source = fileURLToPath(new URL('../remote/helper/', import.meta.url));
const OPEN = '# <build:header>', CLOSE = '# </build:header>';

export function buildHelper(directory = source) {
  const present = readdirSync(directory).filter(name => name.endsWith('.py') && name !== '__init__.py').map(name => name.slice(0, -3)).sort();
  const expected = [...HELPER_MODULES].sort();
  if (present.join() !== expected.join()) throw new Error(`remote/helper modules ${present.join(', ')} do not match HELPER_MODULES`);
  return HELPER_MODULES.map(name => {
    const text = readFileSync(join(directory, name + '.py'), 'utf8').replace(/\r\n/g, '\n');
    const lines = text.split('\n'), start = lines.indexOf(OPEN), end = lines.indexOf(CLOSE);
    if (start < 0 || end < start || lines.indexOf(OPEN, start + 1) >= 0) throw new Error(`remote/helper/${name}.py needs exactly one build header`);
    return [...lines.slice(0, start), ...lines.slice(end + 1)].join('\n');
  }).join('\n');
}

let cached;
export const helperSource = () => (cached ??= Buffer.from(buildHelper(), 'utf8'));

export function writeHelperBundle(directory = fileURLToPath(new URL('../build/remote/', import.meta.url))) {
  mkdirSync(directory, { recursive: true });
  const file = join(directory, 'helper.py');
  writeFileSync(file, helperSource());
  return file;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log('Wrote ' + writeHelperBundle(process.argv[2]));
