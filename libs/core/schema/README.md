# @hk/core/schema

Everything core keeps in PostgreSQL, in one place: the list of its tables and the migrations that
create and change them (ADR 0062).

Changes to `src/migrations/` need Henson's line-by-line review.

## What is here

| What                                            | Where                           |
| ----------------------------------------------- | ------------------------------- |
| The list of every table of core                 | `src/lib/core-schema.ts`        |
| The migrations, in order                        | `src/migrations/NNNN_name.sql`  |
| Loading them for the runner                     | `src/lib/core-migrations.ts`    |
| The definitions as the last migration left them | `src/snapshot.json` (generated) |
| Working out the next migration                  | `src/generate/snapshot.ts`      |

No table is defined here. A table lives in the lib of the service that owns it
(`core/ledger/infra-pg`, `core/tenancy/infra-pg`, …). This lib only puts them together.

## Changing a table

1. Change the table's definition in its own lib.
2. Write the migration:

   ```sh
   node tools/scripts/core-migration.mjs add_due_date
   ```

   It writes `src/migrations/<next number>_add_due_date.sql` and updates `src/snapshot.json`. It
   needs no database.

3. **Read every line of the SQL.** It is a first draft:
   - drizzle-kit sees a renamed column as one dropped and one added, which loses the data;
   - `DROP` and `RENAME` need the `contract-migration` label (CLAUDE.md);
   - a new `NOT NULL` column needs a default or a backfill when the table has rows.
4. Run the tests. Commit the definition, the migration and the snapshot together.

A migration that has been merged is never edited (ADR 0061). Write the next one.

## Adding a table

Define it in its service's lib and return it from that lib's `…Tables` function. If a new lib
defines tables, add it to `coreTables`. A table that belongs to no business goes on its own
lib's list of global tables, with the reason, and that list on `CORE_GLOBAL_TABLES`.

## What the first migration has beyond the tables

`coreIntegrityStatements`: the audit trails and the journals are write-once for a service, a
journal must balance, and a service may read the history of migrations but not change it. Each
statement is explained in the lib it comes from.

## The roles

`deploy/sql/bootstrap.sql` creates them, with the empty schema, before any migration runs:

- `hk_core_owner` owns the schema and every table. It cannot log in.
- `hk_core_app` is what core's services log in as. It owns nothing, so row-level security applies
  to everything it does.
- `hk_migrator` logs in to run migrations, as `hk_core_owner` (`set role`).

## Tests

```sh
pnpm infra:up
HK_TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54320/hk pnpm nx test core-schema
```

- **`core-schema.spec.ts`** needs no database: no two tables share a name, every business table
  is under the tenant policy, and the stored snapshot is the definitions as they are.
- **`core-migrations.integration.spec.ts`** makes two scratch databases. One is built by running
  the migrations, the other straight from the table definitions. PostgreSQL is then asked what
  each contains, and the answers must be the same. It also checks what a service's role may and
  may not do. The scratch databases are dropped afterwards; the three roles stay on the server.
