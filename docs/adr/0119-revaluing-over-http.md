# ADR 0119: Revaluing foreign money over HTTP

- **Status:** Accepted
- **Date:** 2026-12-24
- **Decided by:** Henson, 2026-12-24 (no step-up; one PR with the route and its tests, as for
  ADR 0105)
- **Relates to:** ADR 0105 (the books over HTTP), ADR 0118 (revaluing by the country's rules),
  ADR 0086 (step-up)
- **Supersedes in part:** ADR 0105: "No route for revaluing foreign money yet". The countries'
  packs now say how (ADR 0118), so the route follows.

## Context

The ledger revalues foreign money by the country's rules (ADR 0118), and only code could ask it
to. ADR 0105 held the route back until the packs said which accounts are revalued and how. Both
packs now do.

## Decision

- **`POST /ledger/revaluations`**, under the `/ledger` prefix of the `business` kind, takes
  `journals:create`, the permission the use case checks. It is for someone who acts for the
  whole business: someone limited to branches is refused, as the use case refuses them.
- **No step-up** (decided by Henson). Like a journal entered by hand, what it posts stays on
  record and can be reversed. ADR 0105 keeps the step-up for reopening a closed period only.
- **The request** is `{ asOf, rates }`: the last day of a period, and one unit of each foreign
  currency held in the currency of the books, as decimal text. Where rates come from stays the
  caller's (ADR 0031).
- **The answer** is `201` with `{ journals, reversals, notRevalued, replayed }`: the journals at
  the period end, the reversals of what is owed the next day, what was left out and why, and
  whether the request had already posted them. Journals are shown as `GET /ledger/journals/:id`
  shows them.
- **The request id is core's to make**, `core:journal:<person>:<key>:revaluation`, from the
  `Idempotency-Key`, as ADR 0105 has it for journals: the same key gives the same answer, and
  posts nothing more. A new key finds only what is still different.
- **A refusal has the kind the ledger gives it**: a missing rate, a day that is not a period end
  or a rate for the books' own currency is a `422` (`LEDGER_REVALUATION_INVALID`); a request the
  contract does not allow is a `400`.

## Consequences

- The Postman collection, kept locally and never committed, gains the request.
- Accounting is still the product the route comes with; a business without it is refused.
- The route only calls `core/ledger`'s `revalue`, as merged with ADR 0118; `core/ledger` itself
  does not change here.
