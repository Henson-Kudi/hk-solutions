# ADR 0108: Reading the audit trails over HTTP

- **Status:** Accepted
- **Date:** 2026-12-16
- **Decided by:** Henson: a new permission `audit:view`, held by default by the manager, the
  accountant and the external accountant; oldest first by default, newest first when asked; no
  filters yet; a person's own account trail in the same PR.
- **Relates to:** ADR 0013 (the audit hash chain), ADR 0023 (the account audit trail), ADR 0075
  (checking the chains), ADR 0107 (contacts over HTTP)

## Context

Every business has an audit trail: who did what to which record, and when, each event chained to
the one before by a hash (ADR 0013). Each person also has one of their own, for what happens
outside any business: signing up, signing in, changing a password (ADR 0023). Every service
records into them, and a job checks the chains (ADR 0075), but nobody could read them: there was
no permission for it and no route.

## Decision

- **Routes.**

  | Route                  | Kind     | Does                                         | Needs        |
  | ---------------------- | -------- | -------------------------------------------- | ------------ |
  | `GET /audit-events`    | business | the business's trail, a page at a time       | `audit:view` |
  | `GET /me/audit-events` | account  | the signed-in person's own, a page at a time | a person     |

- **A new permission, `audit:view`, core's.** The owner always has it. By default the manager, the
  accountant and the external accountant have it too: those who answer for the business and its
  books, and the auditors they bring in. The cashier, the storekeeper, the HR officer and the
  viewer do not. A business can change that for its own roles.
- **Someone limited to some branches is refused**, even with the permission. The trail is the
  whole business's, and would show what happened in the other branches.
- **Oldest first by default; newest first with `order=desc`.** Oldest first is how an auditor reads
  a chain; newest first is what a screen shows. `next` is the place to start the following page:
  sent back as `after` when reading oldest first, as `before` when reading newest first. Both may
  be sent together, for a stretch of the chain. 50 events a page, up to 100.
- **Every field the hash covers is given**: the place in the chain, the business (or, for a
  person's own trail, the fixed account tenant and their id), the time, who acted, the action, the
  record, the details, the request, and both hashes. Whoever reads the trail can check it was not
  changed without asking us.
- **No filters yet.** By record, by person or by dates each needs its own index on a write-once
  table. They come when a screen needs them.
- **Reading is not itself recorded.** A page read changes nothing; an export, when it comes, will be
  recorded as `export`.
- **The audit store reads both ways.** `read` takes `beforeSequence` and `order` beside
  `afterSequence`; the conformance suite checks both on every store, in memory and on PostgreSQL,
  and the tests of the suite show it notices a store that ignores either.

## Consequences

- Existing businesses' roles were made from the old defaults. Before launch there are none to
  change; after, a new default would need its own step to reach existing roles.
- Each page is one indexed query on the chain's unique (business, sequence) key, or (user,
  sequence) for a person's own, read forwards or backwards. No migration.
- The details of an event are what the service that recorded it chose to put there. Services
  record ids and the names of fields changed, never secrets or personal identifiers (ADR 0013);
  this route shows them as they are.
