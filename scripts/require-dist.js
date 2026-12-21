import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

if (!existsSync(resolve('dist', 'index.html'))) {
  console.error('dist/index.html is missing. Run "npm run build" first, then run this browser test again from the repository folder.');
  process.exit(1);
}
