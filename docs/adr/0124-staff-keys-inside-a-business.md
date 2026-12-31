# ADR 0124: A staff member's keys stay theirs inside a business

- **Status:** Accepted
- **Date:** 2026-12-26
- **Decided by:** Henson, 2026-12-26 (a staff route on a business enters that business's context,
  and a staff member's keys stay `staff:<id>` there; the trails of such an action are written in
  one transaction).
- **Extends:** ADR 0123, whose rule for a business's own members is unchanged.
- **Relates to:** ADR 0120 (staff actions on a business), ADR 0121 and ADR 0122 (the staff
  routes), plan row 1.4 (idempotency, a money path)

## Context

HK's staff will act on a business: a grant, a move to new prices (ADR 0120, PR 3b). Such a use
case writes in the business's tenant transaction. A staff request has no tenant context (ADR
0121), so the idempotency layer would open a system transaction, which a tenant one cannot join,
and the "own transactions" mode would let a retry after a crash give a second grant.

So a staff route on a business enters that business's context before the idempotency layer, and
the request runs in one tenant transaction, as a member's does. But inside a tenant context
ADR 0123 scopes a key to the business, so a staff member would share keys with the business's
members and with every other member of staff acting there.

## Decision

- **A staff member's key scope is `staff:<staffId>` everywhere**, inside a business too. The
  transaction is still the business's: the scope says whose keys they are, the tenant context
  where the work is saved.
- **For everyone else, ADR 0123 is unchanged**: a business's members share its keys; a person
  outside a business has `person:<userId>`; before sign-in, `public`.
- **The same key from one staff member on two businesses** is not mixed up either: the business
  is in the route, so it is part of the request, and a different request under a used key is
  refused as a reused key (422).
- **Failure-path tests first** (a money path): PR 1 adds them, each that needs the code marked
  `it.failing`; PR 2 changes the scope, and the marks come off.

## Consequences

- PR 3b's routes under `/staff/tenants/:tenantId/businesses/:businessId/...` can take an
  Idempotency-Key with `@Idempotent()` in its one-transaction mode.
