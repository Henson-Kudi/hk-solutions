# migrator

Applies the migrations of the services it is told to, then ends (ADR 0061, ADR 0063). A service
never migrates itself.

## Running it

On your machine, against the Compose database:

```sh
pnpm infra:up
pnpm db:migrate
```

`pnpm db:migrate` builds the app and its image, creates the roles (the `bootstrap` service), and
runs the migrator once in a container. Run it again after pulling a new migration.

Without the image:

```sh
docker compose -f deploy/compose/docker-compose.yml --profile apps run --rm bootstrap
DATABASE_URL=postgres://hk_migrator:local-migrator@127.0.0.1:54320/hk \
  pnpm nx run migrator:serve -- --services core
```

## Configuration

| Variable       | What                                                                             |
| -------------- | -------------------------------------------------------------------------------- |
| `DATABASE_URL` | Where to connect, as `hk_migrator`. Never a service's own role. Never logged.    |
| `HK_SERVICES`  | The services to migrate: `core,sales`. Required: there is no "everything".       |
| `LOG_LEVEL`    | `info` by default.                                                               |
| `--services`   | On the command line, replaces `HK_SERVICES`. Nothing else is read from the line. |

## What a run does

1. Refuses a service it has no migrations for, before it connects.
2. Logs in once, as `hk_migrator`.
3. For each service, core first: becomes the owner of its schema (`set role hk_<service>_owner`),
   applies what the schema has not had yet (`runMigrations` in `@hk/platform/db`), and gives the
   role back.
4. Stops at the first failure. Services after it are not tried.

It ends with 0 when every service asked for is up to date, and with 1 otherwise. Its log is JSON
lines; the reason for a failure is one of them.

## It carries no code of any service

The build copies each service's migrations into `migrations/<service>/` beside `main.js`. That
folder is all the migrator knows of a service: the schema is called as the service and is owned by
`hk_<service>_owner` (ADR 0004).

To add a service, add two lines to `project.json`: its migrations folder under `assets`, and the
same folder under the `inputs` of `build` and `test`. The product generator will do this.

**A spec here does not import a service's lib.** What a spec imports ends up on the list of
packages in the image. Read the service's migrations by path, as the specs do.

## Tests

```sh
pnpm infra:up
HK_TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54320/hk pnpm nx test migrator
```

`nx test` builds the app first.

- `lib/*.spec.ts`: the parts, from the source.
- `lib/migrate-services.integration.spec.ts`: migrating core on PostgreSQL as the migrator's role.
- `built-app.integration.spec.ts`: the built app, run as a process: every migration is in it, every
  package it loads is on its list, its exit codes, its log.
