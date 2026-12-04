# ADR 0065: The frame of a server, and injecting by token

- **Status:** Accepted
- **Date:** 2026-12-04
- **Decided by:** Henson
- **Relates to:** ADR 0003 (platform libs), ADR 0006 (idempotency over HTTP), ADR 0007 (internal
  tokens), ADR 0061 (how migrations are run), ADR 0063 (how a server app is built; this supersedes
  one of its consequences), ADR 0064 (core is put together in one lib), plan row 3.11

## Context

`apps/core` is the first server that answers requests. Every later one (the gateway, the worker,
one per product) has the same frame around its routes: who gets in, that a write runs once, how
an error is answered, when the server says it is ready. This ADR fixes that frame.

It also corrects ADR 0063. That ADR said our Nest code injects by token, which the bundler
needs, and that a built app would be started in a test because "Nest refuses to start when it
cannot resolve something". **That is wrong.** Two platform classes took a constructor parameter
by its type alone. Built with the bundler, Nest started, said so, and left the parameter
undefined: the first request failed with a 500.

## Decision

### Nest injects by token only, and a test checks every class

- **Every constructor parameter Nest fills in names its token**: `@Inject(LOGGER)`,
  `@Inject(Reflector)`. Never the type alone.
- **`findImplicitInjections(app)`** in `platform/nest` lists every parameter of every class the
  running application has Nest make (controllers, providers, guards, interceptors, modules) that
  has no token. Each server has a test that asserts the list is empty.
- It runs from the source, where it is quick, and needs no build. The built app is still started
  in a test, for what only the build can get wrong.
- The auth guard and the idempotency interceptor are corrected.

### What a server is made of is built outside Nest

- `createCoreParts(settings, logger)` makes the database, core's services
  (`@hk/core/assembly`), the health checks, the token verifier and the idempotency store. It is
  plain code.
- `CoreAppModule.register(parts)` hands those to Nest. The module adds no logic.
- **A test makes the same server** with the same two functions on a throwaway schema, with keys
  of its own. Only the settings differ.

### Deny by default, for every route

- The guard of ADR 0007 is installed for the whole app: a route that says nothing needs a valid
  token.
- **Health and metrics are the only open routes**, and the app marks them so in one place. The
  cluster's probes and the scraper carry no token; the gateway does not route these paths.
- A test lists every controller Nest serves and compares it with the app's own list, so a
  controller cannot be served without being under the route-coverage test.

### Every write declares what a repeat does

The interceptor of ADR 0006 is installed for the whole app, on core's own table of keys. A write
route with neither `@Idempotent()` nor `@IdempotencyExempt(reason)` does not run.

### Ready means: the database answers, and the schema is not older than the code

- `/health/ready` is 503 until core's schema has had every migration this release was built with
  (ADR 0061). **The server never applies one.** It starts, stays alive, and waits for the
  migrator.
- A schema that is ahead is ready: that is a roll-back of the code.
- Once the schema is seen to be up to date it is not asked again.
- The answer says only which check failed. Why is in the log.

### Settings

- Read once, from the environment. A missing or bad one stops the start with one log line that
  names the variable, never its value.
- **HK's billing settings have no default.** What a customer is charged, and when, is decided,
  not assumed.
- The key of the one-time codes is at least 32 bytes. Every copy of the server needs the same one.
- Core trusts the public keys it is given, by service name. What each service may ask for is
  listed in the app, and is empty until a route needs a scope.

### Stopping

On SIGTERM the server stops answering, closes its database, and ends with 0. Nest's default is
to end the process by sending itself the signal again, which reads as a crash. The platform's
set-up now uses Nest's clean exit.

## Consequences

- **ADR 0063's "Nest refuses to start when it cannot resolve something" no longer holds, and is
  replaced by the check above.** Its status becomes "Partly superseded by 0065".
- `apps/core` has no route of its own yet. Its frame is tested with one controller that the test
  brings.
- **No message can be sent:** no provider of SMS, email or WhatsApp is written, so the server is
  given no sender. Sign-up cannot work on a server until one is.
- **The server records nothing in the audit trail yet** (ADR 0064).
- CI builds the app and runs the built file. It does not build the image yet. Built by hand, the
  image is 471 MB and runs read-only, without capabilities, as an unprivileged user.
- The graceful stop is tested where signals work. On Windows a process cannot be asked to stop,
  so that one test is skipped there and runs in CI.

## Found here, decided, built next: idempotency and core's use cases

- ADR 0006 runs an `@Idempotent()` handler inside the one database transaction that records its
  key: a tenant transaction for a person, a system one otherwise.
- Many of core's use cases open several transactions, of both kinds, one after the other:
  creating a business, starting a subscription, charging, authorising a person.
  `platform/db` refuses one kind inside the other.
- So such a use case cannot be called from an `@Idempotent()` handler as it stands.

**Henson decided on 2026-12-04: idempotency gets a second way to run a handler.** The key is
claimed, the use case opens its own transactions, then the answer is stored. A client keeps one
contract on every write: send a key, get the same answer back.

- It is not built in this PR. It changes `platform/idempotency` and ADR 0006, so its
  failure-path tests come first, in their own PR, and a new ADR records it.
- The use case must still be safe to repeat, for the case where the server dies between doing
  the work and storing the answer.
- **Rejected:** marking those routes `@IdempotencyExempt` and leaving each use case to answer a
  repeat in its own way. A client would get a different answer the second time, and every new
  write would have to be checked by hand.
- It is needed before core's first write route. The routes the gateway needs only read.

## Alternatives considered

- **Make the bundler write the types** (a plugin that compiles decorated files with `tsc`).
  Rejected: a second compiler in the build, to keep a convenience we do not use. The check is
  smaller and says what is wrong and where.
- **A lint rule against a constructor parameter without `@Inject`.** Rejected: it cannot tell a
  class Nest makes from one made by hand. The test looks at what Nest really makes.
- **Mark health and metrics open in `platform/nest`.** Rejected: that lib would depend on
  `platform/internal-auth`, whose tests use it, so the two would depend on each other.
- **Apply pending migrations when the server starts.** Rejected in ADR 0001 and 0061.
- **Refuse to start while migrations are pending.** Rejected: an orchestrator would restart the
  server in a loop. Not ready is the state it understands.
- **Defaults for the billing settings.** Rejected, above.
