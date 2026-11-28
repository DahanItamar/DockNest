// Architecture boundaries (AGENTS.md): the browser UI, the API/worker and the remote helper stay separate, so a change in
// one cannot quietly pull code across. Each rule reads the import statements of the real files; an exception is allowed
// only when it is listed here by exact file and target.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, dirname, sep } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const files = (dir, pattern) => readdirSync(join(root, dir), { recursive: true }).map(name => join(dir, String(name)))
  .filter(name => pattern.test(name) && statSync(join(root, name)).isFile() && !name.split(sep).includes('node_modules'));
const posix = path => path.split(sep).join('/');
// Relative JavaScript imports of a file, resolved to repository paths (static and dynamic import, export ... from).
function imports(file) {
  const text = readFileSync(join(root, file), 'utf8'), found = [];
  for (const match of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) found.push(posix(relative(root, resolve(root, dirname(file), match[1]))));
  return found;
}
const top = path => path.split('/')[0];
// The Update Center shows release notes with the same parser the release scripts use.
const ALLOWED = new Set(['src/updates/routes.js -> scripts/release-manifest.js']);

function check(dir, pattern, forbidden) {
  const broken = [];
  for (const file of files(dir, pattern)) for (const target of imports(file)) {
    const pair = posix(file) + ' -> ' + target;
    if (forbidden.includes(top(target)) && !ALLOWED.has(pair)) broken.push(pair);
  }
  return broken;
}

test('the browser UI never imports server, worker, helper, script or test code', () => {
  assert.deepEqual(check('web', /\.(js|jsx|mjs)$/, ['src', 'remote', 'updater', 'scripts', 'tests']), []);
});

test('the API and worker never import UI, test or script code (except the listed release-notes parser)', () => {
  assert.deepEqual(check('src', /\.(js|mjs)$/, ['web', 'tests', 'scripts']), []);
});

test('shared code stays shared: it imports nothing from the UI, the API, scripts or tests', () => {
  assert.deepEqual(check('shared', /\.(js|mjs)$/, ['web', 'src', 'scripts', 'tests', 'remote', 'updater']), []);
});

test('every listed exception still exists, so the list cannot hide a removed or renamed import', () => {
  for (const pair of ALLOWED) {
    const [file, target] = pair.split(' -> ');
    assert.ok(imports(file).includes(target), pair);
  }
});

test('the remote helper uses only the Python standard library and its own modules', () => {
  // Python's own parser lists the real import statements (text in docstrings is not code).
  const script = [
    'import ast,json,pathlib,sys',
    'files=sorted(pathlib.Path(sys.argv[1]).glob("*.py"))',
    'own={f.stem for f in files}|{"helper"}',
    'out=[]',
    'for f in files:',
    '    for node in ast.walk(ast.parse(f.read_text(encoding="utf-8"))):',
    '        names=[a.name for a in node.names] if isinstance(node,ast.Import) else [node.module] if isinstance(node,ast.ImportFrom) and node.level==0 and node.module else []',
    '        out+=[f.name+": "+n for n in names if n.split(".")[0] not in sys.stdlib_module_names and n.split(".")[0] not in own]',
    'print(json.dumps({"count":len(files),"foreign":out}))',
  ].join('\n');
  const result = JSON.parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', script, join(root, 'remote', 'helper')], { encoding: 'utf8' }));
  assert.ok(result.count > 10, 'the helper modules were found');
  assert.deepEqual(result.foreign, []);
});
