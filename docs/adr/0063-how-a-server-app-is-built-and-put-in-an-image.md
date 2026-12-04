# ADR 0063: How a server app is built and put in an image, and the migrator

- **Status:** Partly superseded by 0065
- **Date:** 2026-12-04
- **Decided by:** Henson
- **Relates to:** ADR 0001 (D15 migrations, D33 local infrastructure), ADR 0004 (the roles), ADR
  0061 (how migrations are run), ADR 0062 (core's schema), plan sections 7.3, 15 and 16, plan row
  3.11

## Context

Until now the repository had libs and no app. `apps/migrator` is the first thing that runs on a
server, so two questions are answered here once, for every server app that follows (`apps/core`,
`apps/core-worker`, `apps/gateway`, then one per product):

1. How does our TypeScript become something Node can run on a server?
2. How does that get into a container image?

Our libs are not npm packages. One lib finds another through the `paths` of `tsconfig.base.json`,
which only TypeScript and the test runner read. Node itself cannot follow `@hk/platform/db`.

The third question is the migrator's own: how does it know the services it migrates?

## Decision

### An app is bundled into one file; npm packages are not

- `nx build <app>` uses esbuild (`@nx/esbuild`) to put the app's own code, and the code of every
  lib of ours it imports, into one file: `dist/apps/<app>/main.js`.
- **npm packages stay out of that file.** They are installed in the image from a lockfile, so a
  scanner can see every package and its version.
- The file is CommonJS, for Node 24.
- **The build does not check types.** The `typecheck` target does, and both run on every PR.
- The build also writes `meta.json`, the list of what went into the file. Tests read it.

### The build writes the list of packages the image needs

- Beside `main.js` the build writes a `package.json` with one exact version per package, and a
  `pnpm-lock.yaml` cut down from the repository's to those packages (Nx: `generatePackageJson`).
- **The list is never short.** A test of each built app fails when the file loads a package that
  is not on it. On a developer's machine every package is in reach, so without that test a missing
  one would go unseen until the container starts.
- **The list can be long.** Nx puts on it every package that any lib the app is built from could
  load, and what the app's tests import. A package on the list that is never loaded is some
  megabytes in the image and nothing else.

### One Dockerfile for every server app

`deploy/docker/node-app.Dockerfile` (differs from plan section 15, which gave each app its own).

- **The app is built first, outside Docker. The build context is that app's build output and
  nothing else.** No other file of the repository can end up in an image or in a build layer: not
  an `.env`, not `docs/plan/`, not another service's code.
- A first stage installs exactly what the lockfile says, without development packages. No install
  script of a package runs.
- The image starts from the official Node 24 image on Debian (`slim`), named by digest. Dependabot
  proposes the next one.
- **It runs as an unprivileged user,** and nothing in `/app` is writable by it.
- Source maps are on, so an error in the log names a line of our source.

### The migrator carries no code of any service

- Its build copies each service's migrations into `migrations/<service>/`. That folder is all the
  migrator knows of a service.
- The rest follows from the name, as ADR 0004 names things: the schema is called as the service,
  and its owner is `hk_<service>_owner`. A test in `core/schema` fails if core stops following
  this.
- **Why:** it runs with the rights of the owner of every table, so it should carry as little as
  it can. Importing core's schema lib to learn two names brought all of core into it (229 files,
  and the queue and spreadsheet packages with them). As it is, the migrator is 34 files of ours.

### What a run of the migrator does

- It reads the services to migrate from `HK_SERVICES` ("core,sales"), or from `--services` when
  run by hand. **There is no "everything":** a deployment says what it runs.
- It refuses a name it has no migrations for, before it connects.
- It takes the services in a fixed order, core first, whatever order they were named in.
- It logs in once, as `hk_migrator`. For each service it becomes the owner of that schema
  (`set role`), runs the runner of ADR 0061, and gives the role back.
- **The first failure stops the run.** Later services are not tried.
- It ends with 0 when every service asked for is up to date, with 1 otherwise. What went wrong is
  one line of its log. The database URL is in no line.
- The URL comes from the environment only, never from the command line, where it would show in
  the list of processes.

### On a developer's machine

- `pnpm db:migrate` builds the migrator and its image, creates the roles, and runs it once.
- A Compose service, `bootstrap`, runs `deploy/sql/bootstrap.sql` and then gives the roles that
  log in a local password (`deploy/sql/local-passwords.sql`). The file holds no password: Compose
  passes its defaults, or what `deploy/compose/.env` says. Only a local database ever gets these.
- Both one-shot services are in a Compose profile, `apps`. `pnpm infra:up` does not start them,
  because `docker compose up --wait` takes a container that has ended, even well, for a failure.

### The built app is tested as it is shipped

Each app's `test` target builds it first. One spec runs the built file as a process and checks
what only the build can get wrong: a migration that was not copied, a missing package, the exit
code, a last log line lost as the process ends.

## Consequences

- **An image cannot be built from a fresh checkout by `docker build` alone.** `nx build` comes
  first. `pnpm db:migrate` does both, and the release pipeline will.
- **esbuild does not write the type information Nest uses to inject by class.** Our Nest code
  injects by token (`@Inject(LOGGER)`), which needs none. `apps/core` must keep to that, and its
  PR adds the check: its built app is started in a test, and Nest refuses to start when it cannot
  resolve something.
- Nest 12 ships as ES modules only. Node 24 can load those from a CommonJS file. This is proven
  for the migrator's packages only; `apps/core` proves it for Nest.
- **A new migration does not make Nx see the migrator as changed,** because the migrator imports
  nothing of core. Its build and tests name the migrations folder as an input instead, so a cached
  build is never reused across a new migration. The product generator adds two lines per product:
  the folder to copy, and the same folder as an input.
- A spec in an app that imports a lib can put packages on the image's list. For the migrator this
  is why its specs read core's migrations by path.
- **CI builds the app and tests it, but does not build the image yet.** That comes with the
  Compose stack (plan row 3.11, later part), which cannot come up without it.
- The migrator's image is 376 MB, of which Node's own image is 336 MB.
- New development packages: `@nx/esbuild` and `esbuild`.

## Alternatives considered

- **Compile each lib with `tsc` and run the files as they are.** Rejected: Node would need to be
  taught our `paths` at run time, or every lib would have to become a real package.
- **webpack, which Nx sets up for a Nest app by default.** Rejected: slower and more to configure.
  Its one advantage is that it writes the type information for injection by class, which we do
  not use.
- **Bundle the npm packages too,** for an image with one file and no install. Rejected: a scanner
  could no longer see which packages are inside, and some packages do not survive bundling
  (pino's workers, Nest's optional parts).
- **Build inside Docker,** so that `docker build` works from a fresh checkout. Rejected: the
  context would be the whole repository, every image build would install all 1,600 packages, and
  one careless `COPY` could put a private file in a layer.
- **Work out the exact list of packages from the bundle.** Rejected for now: it is a script of
  our own in place of a tested part of Nx, to save a few megabytes. It stays possible.
- **Alpine, or an image without a shell ("distroless").** Alpine is smaller but uses another C
  library, which Node supports less well. Distroless is tighter and is worth a second look when
  images are scanned and signed for release.
- **Let the migrator import each service's schema lib.** Rejected, above.
- **Migrate every service when `HK_SERVICES` is not set.** Rejected: a deployment that forgot the
  variable would migrate schemas it does not run.
