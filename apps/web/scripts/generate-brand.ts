/**
 * Writes the static Pliego SVGs to public/ (run: `pnpm --filter @latexws/web brand`).
 * The files carry a prefers-color-scheme rule, so they invert in dark mode on their own.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ICON_OPTIONS, illustrationSvg, markSvg } from '../src/lib/brand/pliego.ts';

const pub = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const files = {
  'favicon.svg': markSvg({ ...ICON_OPTIONS, standalone: true }),
  'pliego-mark.svg': markSvg({ cell: 4, standalone: true }),
  'pliego-illustration.svg': illustrationSvg({ standalone: true }),
};
for (const [name, svg] of Object.entries(files)) {
  writeFileSync(join(pub, name), `${svg}\n`);
  console.log(`${name}  ${(svg.length / 1024).toFixed(1)} KB`);
}
