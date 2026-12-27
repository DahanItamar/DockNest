import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
export const BADGE_FOLDER = 'docs/media/badges';
const versionWidth = version => [...version].reduce((sum, char) => sum + (/\d/.test(char) ? 7 : 4), 0);

function badge({ label, value, labelWidth, valueWidth }) {
  const left = labelWidth + 12, right = valueWidth + 12, width = left + right, title = `${label}: ${value}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" viewBox="0 0 ${width} 20" role="img" aria-label="${title}">
  <title>${title}</title>
  <rect width="${left}" height="20" fill="#555"/>
  <rect x="${left}" width="${right}" height="20" fill="#0D786C"/>
  <g fill="#fff" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
    <text x="6" y="14" textLength="${labelWidth}" lengthAdjust="spacingAndGlyphs">${label}</text>
    <text x="${left + 6}" y="14" textLength="${valueWidth}" lengthAdjust="spacingAndGlyphs">${value}</text>
  </g>
</svg>
`;
}

export function badges(version) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) throw new Error('package.json has no usable version');
  return {
    'version.svg': badge({ label: 'version', value: version, labelWidth: 40, valueWidth: versionWidth(version) }),
    'ci.svg': badge({ label: 'CI', value: 'GitHub Actions', labelWidth: 12, valueWidth: 82 }),
    'self-hosted.svg': badge({ label: 'deployment', value: 'self-hosted', labelWidth: 65, valueWidth: 61 }),
    'license.svg': badge({ label: 'license', value: 'AGPL-3.0', labelWidth: 38, valueWidth: 51 }),
  };
}

export const packageVersion = () => JSON.parse(readFileSync(new URL('package.json', root), 'utf8')).version;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folder = new URL(`${BADGE_FOLDER}/`, root);
  mkdirSync(folder, { recursive: true });
  for (const [name, svg] of Object.entries(badges(packageVersion()))) writeFileSync(new URL(name, folder), svg);
}
