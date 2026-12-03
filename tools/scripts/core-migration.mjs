/**
 * Writes core's next migration from its table definitions (ADR 0062).
 *
 *   node tools/scripts/core-migration.mjs add_due_date
 *
 * It compares the definitions as they are now with the snapshot stored when
 * the last migration was written, writes the difference as
 * libs/core/schema/src/migrations/<next number>_<name>.sql and stores the new
 * snapshot. It needs no database.
 *
 * What it writes is a first draft. Read every line before committing it:
 * drizzle-kit sees a renamed column as one dropped and one added, which
 * would lose the data. A migration with DROP or RENAME needs the
 * contract-migration label (CLAUDE.md).
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';
import { format } from 'prettier';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const LIB = join(ROOT, 'libs/core/schema/src');
const MIGRATIONS = join(LIB, 'migrations');
const SNAPSHOT = join(LIB, 'snapshot.json');

const name = process.argv[2];
if (name === undefined || !/^[a-z0-9]+(_[a-z0-9]+)*$/.test(name)) {
  console.error(
    'Give the migration a name in lower-case words: node tools/scripts/core-migration.mjs add_due_date',
  );
  process.exit(1);
}

// The libs import one another by their workspace names.
const { paths } = JSON.parse(
  readFileSync(join(ROOT, 'tsconfig.base.json'), 'utf8'),
).compilerOptions;
const alias = Object.fromEntries(
  Object.entries(paths).map(([key, [target]]) => [key, join(ROOT, target)]),
);
const jiti = createJiti(import.meta.url, { alias });
const { currentSnapshot, nextMigrationStatements } = await jiti.import(
  join(LIB, 'generate/snapshot.ts'),
);

const previous = existsSync(SNAPSHOT)
  ? JSON.parse(readFileSync(SNAPSHOT, 'utf8'))
  : undefined;
const statements = await nextMigrationStatements(previous);
if (statements.length === 0) {
  console.log(
    'The tables are as the last migration left them. Nothing to write.',
  );
  process.exit(0);
}

const numbers = readdirSync(MIGRATIONS)
  .map((file) => /^(\d{4})_.*\.sql$/.exec(file)?.[1])
  .filter((number) => number !== undefined)
  .map(Number);
const next = String(Math.max(0, ...numbers) + 1).padStart(4, '0');
const file = `${next}_${name}.sql`;

writeFileSync(join(MIGRATIONS, file), `${statements.join('\n\n')}\n`);
writeFileSync(
  SNAPSHOT,
  await format(JSON.stringify(currentSnapshot()), { parser: 'json' }),
);
console.log(`Wrote ${file}: ${statements.length} statements. Read every line.`);
