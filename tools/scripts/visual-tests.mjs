// The design system's screenshot tests (ADR 0129), in Playwright's own
// Linux image, here and in CI, so the reference images match to the pixel.
//
//   node tools/scripts/visual-tests.mjs            compare with the images
//   node tools/scripts/visual-tests.mjs --update   write new images
//
// Storybook is built here (its files are the same anywhere); only the
// browser runs in the image. On Windows the repo is mounted where pnpm's
// links point inside Docker Desktop (/mnt/host/c/...), so they resolve.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const update = process.argv.includes('--update');
const root = process.cwd();
const { version } = JSON.parse(
  readFileSync('node_modules/@playwright/test/package.json', 'utf8'),
);
const image = `mcr.microsoft.com/playwright:v${version}-noble`;
const inside =
  process.platform === 'win32'
    ? `/mnt/host/${root[0].toLowerCase()}${root.slice(2).replaceAll('\\', '/')}`
    : root;

// npx is a .cmd script on Windows, which only a shell can start; its
// arguments are fixed. Docker is a program and needs no shell.
/** Nx's own command, as its package.json names it. */
function nxCli() {
  const manifest = createRequire(import.meta.url).resolve('nx/package.json');
  const { bin } = JSON.parse(readFileSync(manifest, 'utf8'));
  return join(dirname(manifest), bin.nx);
}

const run = (command, args) =>
  execFileSync(command, args, { stdio: 'inherit' });

// Nx through Node itself: no shell, on Windows as anywhere.
run(process.execPath, [nxCli(), 'build-storybook', 'client-design-system']);
run('docker', [
  'run',
  '--rm',
  '--ipc=host',
  '-v',
  `${root}:${inside}`,
  '-w',
  inside,
  image,
  'node',
  'node_modules/@playwright/test/cli.js',
  'test',
  '-c',
  'libs/client/design-system/visual/playwright.config.ts',
  ...(update ? ['--update-snapshots'] : []),
]);
