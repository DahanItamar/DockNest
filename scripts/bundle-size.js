// Size of the built UI for the CI run summary: every JS and CSS file under dist/assets, raw and gzip, largest first,
// with the total, so a pull request that makes the download noticeably bigger is visible. Reads only the build output.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const directory = join(process.argv[2] || 'dist', 'assets');
const names = (await readdir(directory).catch(() => [])).filter(name => /\.(js|css)$/.test(name));
const rows = [];
for (const name of names) { const bytes = await readFile(join(directory, name)); rows.push({ name: name.replace(/-[A-Za-z0-9_-]{8}(?=\.(js|css)$)/, ''), raw: bytes.length, gzip: gzipSync(bytes).length }); }
const kb = value => (value / 1024).toFixed(1) + ' KB';
if (!rows.length) { console.log('## Bundle size\n\nNo built assets found.'); process.exit(0); }
rows.sort((a, b) => b.gzip - a.gzip);
const total = rows.reduce((sum, row) => ({ raw: sum.raw + row.raw, gzip: sum.gzip + row.gzip }), { raw: 0, gzip: 0 });
console.log('## Bundle size\n\nTotal: **' + kb(total.gzip) + ' gzip** (' + kb(total.raw) + ' raw), ' + rows.length + ' files\n');
console.log('| File | Raw | Gzip |\n|---|---:|---:|');
for (const row of rows.slice(0, 15)) console.log('| ' + row.name + ' | ' + kb(row.raw) + ' | ' + kb(row.gzip) + ' |');
