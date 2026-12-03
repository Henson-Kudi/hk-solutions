# ADR 0062: Core's schema is one history, kept in one lib

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** Henson
- **Relates to:** ADR 0001 D15 (one migration stream per schema), ADR 0004 (tenant isolation and
  the roles), ADR 0013 (which left core's stream to this row), ADR 0061 (how migrations are run),
  plan sections 7.1 and 7.3, plan row 3.11

## Context

Core is eleven services in one PostgreSQL schema. Each defines its own tables in its own lib, and
until now the only thing that ever created them was a test, from those definitions.

ADR 0001 says a schema has one migration stream. ADR 0013 left open where core's lives, since no
single lib owns the schema. ADR 0061 gave us the runner. This ADR settles the rest: where the
list of tables and the migrations are kept, how a migration is written, and how we know the
migrations and the definitions still say the same thing.

## Decision

### One lib lists every table: `core/schema`

- `coreTables` puts together the tables of every service of core, and the platform's three
  (outbox, inbox, idempotency keys), which every service has in its own schema.
- **No table is defined there.** A table stays in the lib of the service that owns it.
- Two tables with the same name are refused when the list is built.
- The lib also lists the tables that belong to no business, from each service's own list, for the
  tenant checks.

### The migrations are files in that lib

- They are in `libs/core/schema/src/migrations/`, and are applied by the runner of ADR 0061.
- **The first one creates everything**: every table, index, constraint and policy, then what the
  tables need beyond their definitions (the audit trails and the journals are write-once, a
  journal balances, and the history of migrations is read-only for a service).
- A migration never creates the schema or a role.

### The schema and the roles come first, from `deploy/sql/bootstrap.sql`

- A superuser runs it once per environment. It can be run again.
- It creates, for core: `hk_core_owner`, which owns the schema and the tables and cannot log in;
  and `hk_core_app`, which core's services log in as and which owns nothing.
- It creates `hk_migrator`, which logs in to run migrations and works as the owner of the schema
  it is migrating (`set role`).
- **There is no password in the file** (differs from plan section 7.1, which passed them in as
  variables). A role that logs in is created without a password, so it cannot log in until the
  environment gives it one. Nothing secret is in the repository, and the same file serves every
  environment and the tests.

### A migration is written by a tool, then read by a person

- `node tools/scripts/core-migration.mjs <name>` compares the table definitions as they are now
  with a stored description of them as the last migration left them (`snapshot.json`, in
  drizzle-kit's format), writes the difference as the next SQL file and stores the new description.
  It needs no database.
- What it writes is a first draft. drizzle-kit sees a renamed column as one dropped and one
  added. Every line is read before it is committed, and reviewed by Henson.
- **`snapshot.json` is generated and is not reviewed line by line.** A test fails when it is not
  exactly the definitions as they are.

### Two tests keep the definitions and the migrations in step

- **The stored description equals the definitions.** So a table definition cannot change without
  the tool being run, which writes a migration.
- **The migrations build what the definitions describe.** One scratch database is built by
  running the migrations, another straight from the definitions. Then PostgreSQL is asked what
  each contains: tables and their owners, columns, constraints, indexes, policies, triggers,
  functions and grants. The two answers must be the same. So a migration edited by hand cannot
  drift from the definitions either.

These tests run on scratch databases, not scratch schemas, because the migrations name the schema
and the roles as they are in production.

## Consequences

- A change to a table of core is now three things in one PR: the definition, the migration the
  tool writes, and the new `snapshot.json`.
- `0001_initial.sql` is about 1,800 lines. It is the table definitions Henson has already
  reviewed lib by lib, as SQL. It needs his line-by-line review once more, as SQL.
- Until the first deployment, nothing has had `0001`. It is still not edited: a change is `0002`.
  The habit matters more than the saving.
- The tests leave the three roles on the test server. They own nothing there once the scratch
  databases are dropped.
- Each product will have its own schema, its own roles in the bootstrap file and its own
  migrations, in its `infra-pg` lib, since a product is one service with one lib of tables. The
  tool is for core today; the product generator will bring its own (row 5.1).
- Passwords for the roles are an environment's matter: Compose for development (with
  `apps/migrator`, next), a secret store in production.

## Alternatives considered

- **A migration stream per service of core.** Rejected: they are deployed together as one
  server on one schema, so eleven histories would have to be run in an order kept by hand, for
  no gain. ADR 0001 D15 already asks for one stream per schema.
- **Ask drizzle-kit to compare the definitions with a live database** (`pushSchema`). Tried and
  rejected: called from a program it prints a progress spinner and ends the process. It is made
  for a person at a terminal.
- **No stored description: work out each migration from a database built by the earlier ones.**
  Rejected for the same reason: it needs that comparison.
- **Write migrations by hand.** Rejected: the plan asks for generated and then reviewed, and 66
  tables by hand is where mistakes come from. The comparison test would still catch them, so this
  stays possible for the rare change the tool cannot express.
- **Passwords as variables of the bootstrap file.** Rejected, above.
