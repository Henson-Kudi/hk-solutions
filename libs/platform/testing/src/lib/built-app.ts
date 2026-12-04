import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';

/**
 * What a built server app is made of, read from its build output
 * (`dist/apps/<app>`, ADR 0063). For the test each app has of itself as it
 * is shipped.
 */
export interface BuiltApp {
  /** The npm packages main.js loads when it runs, by name. */
  packagesLoaded: string[];
  /** The files of this repository that were put into main.js. */
  sourceFiles: string[];
  /** The packages the image will install, with their versions. */
  packagesListed: Record<string, string>;
  /** Whether the build wrote the lockfile the image installs from. */
  hasLockfile: boolean;
}

interface Metafile {
  inputs: Record<string, unknown>;
  outputs: Record<string, { imports: { path: string; external?: boolean }[] }>;
}

/** "@scope/name/sub/path" and "name/sub/path" both load one package. */
const packageOf = (path: string): string =>
  path
    .split('/')
    .slice(0, path.startsWith('@') ? 2 : 1)
    .join('/');

export const readBuiltApp = (directory: string): BuiltApp => {
  const meta = JSON.parse(
    readFileSync(join(directory, 'meta.json'), 'utf8'),
  ) as Metafile;
  const manifest = JSON.parse(
    readFileSync(join(directory, 'package.json'), 'utf8'),
  ) as { dependencies?: Record<string, string> };

  const loaded = new Set<string>();
  for (const output of Object.values(meta.outputs)) {
    for (const imported of output.imports) {
      const builtin =
        imported.path.startsWith('node:') ||
        builtinModules.includes(imported.path);
      if (imported.external === true && !builtin) {
        loaded.add(packageOf(imported.path));
      }
    }
  }
  return {
    packagesLoaded: [...loaded].sort(),
    sourceFiles: Object.keys(meta.inputs).sort(),
    packagesListed: manifest.dependencies ?? {},
    hasLockfile: existsSync(join(directory, 'pnpm-lock.yaml')),
  };
};

/**
 * The packages main.js loads that the image would not have. On a
 * developer's machine every package of the repository is in reach, so a
 * missing one goes unseen until the container starts.
 */
export const packagesMissingFrom = (app: BuiltApp): string[] =>
  app.packagesLoaded.filter((name) => !(name in app.packagesListed));
