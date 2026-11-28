// Turns an lcov file into a short Markdown table for the CI run summary: total line coverage, then each top folder
// under src/ from least to most covered, so untested areas stand out. Reads only the lcov file it is given.
import { readFile } from 'node:fs/promises';

const text = await readFile(process.argv[2] || 'lcov.info', 'utf8').catch(() => '');
const groups = new Map();
let file = null, total = { found: 0, hit: 0 };
for (const line of text.split('\n')) {
  if (line.startsWith('SF:')) file = line.slice(3).split('\\').join('/').replace(/^.*?\/(src|shared)\//, '$1/');
  else if (file && (line.startsWith('LF:') || line.startsWith('LH:'))) {
    const parts = file.split('/'), key = parts.length > 2 ? parts.slice(0, 2).join('/') + '/' : parts[0] + '/ (top level)';
    const entry = groups.get(key) || { found: 0, hit: 0 }, value = Number(line.slice(3));
    if (line.startsWith('LF:')) { entry.found += value; total.found += value; } else { entry.hit += value; total.hit += value; }
    groups.set(key, entry);
  } else if (line === 'end_of_record') file = null;
}
const percent = entry => entry.found ? (100 * entry.hit / entry.found).toFixed(1) + '%' : 'n/a';
if (!total.found) { console.log('## Coverage\n\nNo coverage data was produced.'); process.exit(0); }
console.log('## Coverage\n\nLines covered by the Node tests: **' + percent(total) + '** (' + total.hit + ' of ' + total.found + ')\n');
console.log('| Area | Lines | Covered |\n|---|---:|---:|');
for (const [key, entry] of [...groups].sort((a, b) => a[1].hit / a[1].found - b[1].hit / b[1].found)) console.log('| ' + key + ' | ' + entry.found + ' | ' + percent(entry) + ' |');
