# ADR 0125: A staff action on a business, in both trails at once

- **Status:** Accepted
- **Date:** 2026-12-31
- **Decided by:** Henson, 2026-12-26 (the platform entry is written in the business's own
  transaction) and 2026-12-31 (billing's audit event names its actor's type).
- **Builds on:** ADR 0120, which puts every staff action in the platform trail and a staff action
  on a business in that business's trail too; ADR 0103 (billing's entries); ADR 0124 (a staff
  route on a business runs in that business's transaction).

## Context

ADR 0120 asks for a grant or a move to new prices to be in two trails: the business's, so the
business sees who at HK did it, and HK's platform trail, which holds every staff action. Three
things stood in the way:

- The business trail's table refused a staff actor: its check allowed `user`, `service` and
  `system` only (migration 0001).
- The platform trail's store wrote only in a system transaction, and a business's change is saved
  in a tenant one. The two kinds cannot be nested.
- Billing's audit event named only an actor's id, and its adapter recorded every id as a `user`:
  a staff member's move to new prices would have named a person who does not exist. Entitlements
  recorded grants and the policy through a port that core never connected.

## Decision

- **Both entries are written in the business's own transaction**, with the change: all three are
  saved, or none. The platform trail's store writes in the transaction that is open, of either
  kind. Its table belongs to no business and has no tenant policy, so a business's transaction may
  write it; it still takes the platform chain's lock, so the chain stays one.
- **The business trail accepts a staff actor.** Migration 0017 drops the check and adds it again
  with `staff`, under the `contract-migration` label. An account's trail still refuses one: staff
  do not act on a person's own account.
- **Billing's audit event says who its actor is**: `actorType` is `user`, `staff` or `system`,
  beside `actorId`. The reviewed failure-path tests that record billing's events gain that one key
  each; nothing in them is loosened.
- **What goes where.**
  - A grant or taking one back, and a move to new prices: in the business's trail and the
    platform's. The platform entry names the business (`tenantId`, `businessId` in its details).
  - A price book's publication and HK's policy belong to no business: in the platform trail only.
  - A person's change and the system's (billing's worker, a provider's notice) never go in the
    platform trail. What entitlements writes for billing is still not recorded again (ADR 0103).
- **Every adapter is given the platform trail.** It is not optional, so a staff action cannot be
  left out of it by a wiring slip.

## Consequences

- A staff action on a business holds the platform chain's lock until the business's transaction
  ends. These transactions are short, and staff actions are few.
- Re-adding the check reads the whole `audit_events` table under a lock that stops writes to it.
  Nothing is live yet. On a large table later, a check would be added `NOT VALID` and validated
  after.
- The routes that do these actions follow (PR 3b-2), each in the business's transaction (ADR 0124).
