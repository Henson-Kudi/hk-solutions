/**
 * Checks the migrations a branch adds or touches (ADR 0061, CLAUDE.md).
 *
 *   node tools/scripts/check-migrations.mjs <base commit>
 *
 * It compares the branch with where it left the base and fails when:
 *
 * 1. a migration that is already on the base was changed, renamed or
 *    removed. A database that has had it would refuse the changed file, and
 *    a new database would be built differently from the old ones. There is
 *    no way round this one: write a new migration.
 *
 * 2. a new migration has DROP or RENAME in it and the pull request does not
 *    carry the contract-migration label. CI sets HK_CONTRACT_MIGRATION to
 *    "true" when it does.
 *
 * A migration is any .sql file in a folder called "migrations".
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const LABEL = 'contract-migration';

const base = process.argv[2];
if (base === undefined || !/^[\w./-]+$/.test(base)) {
  console.error(
    'Give the commit to compare with: node tools/scripts/check-migrations.mjs origin/main',
  );
  process.exit(2);
}
const labelled = process.env.HK_CONTRACT_MIGRATION === 'true';

// What changed since the branch left the base, with renames shown as such.
const diff = spawnSync(
  'git',
  ['diff', '--name-status', '-M', `${base}...HEAD`],
  { cwd: ROOT, encoding: 'utf8' },
);
if (diff.status !== 0) {
  console.error(diff.stderr.trim());
  process.exit(2);
}

const isMigration = (path) => /(^|\/)migrations\/[^/]+\.sql$/.test(path);

const { paths } = JSON.parse(
  readFileSync(join(ROOT, 'tsconfig.base.json'), 'utf8'),
).compilerOptions;
const alias = Object.fromEntries(
  Object.entries(paths).map(([key, [target]]) => [key, join(ROOT, target)]),
);
const { findContractStatements } = await createJiti(import.meta.url, {
  alias,
}).import(join(ROOT, 'libs/platform/db/src/lib/contract-statements.ts'));

const problems = [];
let added = 0;
for (const line of diff.stdout.split('\n').filter(Boolean)) {
  const [status, ...files] = line.split('\t');
  if (!files.some(isMigration)) {
    continue;
  }
  if (status !== 'A') {
    const what = status.startsWith('R')
      ? 'renamed or moved'
      : status === 'D'
        ? 'removed'
        : 'changed';
    problems.push(
      `${files[0]} is already on the base and was ${what}. A merged migration is never touched: write a new one.`,
    );
    continue;
  }
  added += 1;
  const [file] = files;
  const found = findContractStatements(readFileSync(join(ROOT, file), 'utf8'));
  if (found.length > 0 && !labelled) {
    for (const { line: number, text } of found) {
      problems.push(`${file}:${number} takes something away: ${text}`);
    }
    problems.push(
      `${file} needs the "${LABEL}" label on the pull request, and Henson's approval.`,
    );
  }
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(
  `Migrations: ${added} new, none of the merged ones touched${labelled ? `, "${LABEL}" label present` : ''}.`,
);
