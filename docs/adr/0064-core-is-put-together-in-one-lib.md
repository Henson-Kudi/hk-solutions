# ADR 0064: Core is put together in one lib

- **Status:** Accepted
- **Date:** 2026-12-04
- **Decided by:** Henson
- **Relates to:** ADR 0056 (entitlements inside another service's unit of work), ADR 0057 (how the
  services of core answer one another), ADR 0059 and 0060 (answers written since), plan row 3.11

## Context

ADR 0057 put each answer one service gives another in the answering service's own lib. It left
open where they are all handed out: "where the server is put together is the one place that names
both". Until now that place was the set-up of one test, the journey from sign-up to a paid period.

Row 3.11 brings two servers that need the same core, `apps/core` and `apps/core-worker`. ADR 0057
considered a lib that only assembles, rejected it "for now", and said it may come with this row.

## Decision

### One lib assembles: `core/assembly`

- `assembleCore` makes every service of core over PostgreSQL and hands each its answers.
- It is given what a deployment decides: the database, the tables, the countries it serves, the
  clock, the secret for one-time codes, the senders of messages, HK's billing settings.
- It is plain code, with no framework. `apps/core` and `apps/core-worker` call it; their Nest
  modules only pass its services on.

### It decides nothing

- **A rule of the business is never written there.** It goes in the lib of the service that owns
  it, as ADR 0057 says, so that the desktop and the phone get it too.
- The answers stay where they are. This lib moves none of them.

### Its test is the journey

- The lib has no tests of its own. `core/onboarding/journey` now runs on the core it makes, so
  what is tested is what the server runs, not a copy of it kept in a test.
- The journey's tests did not change: only its set-up did. Two things were added beside them,
  because the journey would pass without either being right:
  - what a deployment decides reaches the services (the key of the one-time codes, how hard a
    password is hashed, the name in a message), tested by making core twice and telling the two
    apart;
  - the chart asks entitlements which products a business has. On the usual way in, the chart is
    made before any product is chosen, so that question was only ever answered "none".
- Two of the journey's tests need a service made again with one piece that fails (a store that cannot save, a
  server that stops half-way). For those, `assembleCore` also returns what billing and charging
  were made from (`parts`).

### Only apps and tests can import it

- It carries the tag `scope:core` and no layer. No `domain`, `application` or `infra-pg` lib is
  allowed a lib without a layer, so the lint rules already refuse them. No rule was added.

### It grows with the routes

It holds what the journey uses today: identity (accounts, access), tenancy (businesses,
locations), the chart, the ledger, entitlements, billing and onboarding. The rest joins as its
routes are written, each tested where it is first used:

- contacts, the catalog and documents still ask questions nobody has answered for real;
- only identity can write to the audit trail today;
- sessions, passkeys, invitations, the PIN, settings, opening balances, reports, changes to a
  subscription and files need no new answer.

## Consequences

- **The server records nothing in the audit trail until the piece that writes to it exists for
  each service.** That is owed before any deployment, and is listed in the lib's README.
- A change to how core is put together is one change, in one file, tested by the journey.
- The journey now creates all 66 tables of core where it created those of seven services, so its
  set-up is a little slower.
- A desktop or a phone will need its own assembly over SQLite, from the same answers. That is for
  the phase that brings them.

## Alternatives considered

- **Put core together in `apps/core`'s Nest modules.** Rejected: `apps/core-worker` needs the same
  core, and the journey could then only test a copy.
- **Give the lib a test of its own instead of the journey.** Rejected: it would repeat the
  journey with less in it.
- **Assemble every service now, with stand-ins where no answer exists.** Rejected: a stand-in in
  the server is a service that looks present and is not.
- **Let a test replace a piece through an option of `assembleCore`.** Rejected: an option that
  only tests use, in the function the server calls. Returning the parts changes nothing the
  server does.
