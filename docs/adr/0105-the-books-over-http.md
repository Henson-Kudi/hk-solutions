# ADR 0105: The books over HTTP

- **Status:** Partly superseded by 0119
- **Date:** 2026-12-12
- **Decided by:** Henson chose a step-up for reopening a closed period and for nothing else here. The
  points marked _proposed_ are defaults put forward in this PR, for Henson to confirm or change at
  review.
- **Relates to:** ADR 0029 and ADR 0030 (the ledger), ADR 0031 (revaluation), ADR 0035 and ADR 0058
  (opening balances), ADR 0086 (step-up), ADR 0104 (the chart over HTTP)

## Context

The ledger posted, reversed and closed, and only code could ask it to. Opening balances were not put
together on the server at all. Nothing people did to the books was recorded in the audit trail.

## Decision

- **Routes**, under `/ledger`, a new prefix of the `business` kind:

  | Route                                                | Needs                       |
  | ---------------------------------------------------- | --------------------------- |
  | `POST /ledger/journals`                              | `journals:create`           |
  | `GET /ledger/journals/:journalId`                    | `journals:view`             |
  | `POST /ledger/journals/:journalId/reverse`           | `journals:reverse`          |
  | `POST /ledger/fiscal-years`                          | `periods:close`             |
  | `GET /ledger/periods`                                | `periods:view`              |
  | `POST /ledger/periods/:periodId/soft-close`, `/open` | `periods:soft_close`        |
  | `POST /ledger/periods/:periodId/close`               | `periods:close`             |
  | `POST /ledger/periods/:periodId/reopen`              | `periods:reopen`, a step-up |
  | `GET /ledger/opening-balances`                       | `accounts:view`             |
  | `PUT /ledger/opening-balances`                       | `accounts:opening_balances` |
  | `GET /ledger/exceptions`                             | `journals:view`             |
  | `POST /ledger/exceptions/:exceptionId/retry`         | `journals:create`           |

  The permissions of journals and periods belong to the Accounting product. Opening balances are
  every business's.

- **A step-up to reopen a closed period, and only for that.** Figures already reported or filed can
  change after it. A step-up belongs to a route, so each change of a period has a route of its own,
  and the others ask the ledger to keep a closed period closed (`keepClosed`). The ledger checks it
  under the lock on the calendar, so a period closed a moment before is not reopened either.
- **The id a journal is kept under is core's to make**: `core:journal:<person>:<key>:<step>`, from
  the `Idempotency-Key`. The ledger gives one journal for one id, products' events included. Were
  the id the client's to choose, a journal could take the id of an event, and that event would then
  count as posted.
- **A refusal has the kind it deserves**, as ADR 0104 has it for the chart. A date in a closed or
  locked period, a journal already reversed and a change the calendar does not allow are conflicts
  (409), and an unknown period is a 404. They were all 422. Codes and rules are unchanged.
- **A posting that failed is shown without its amounts** _(proposed)_: the document, the reason and
  the line are what is needed to put it right.
- **What people do to the books goes in the business's audit trail**: journals by their number,
  periods with the step-up that reopened them. Never an amount.

## Consequences

- **No route for revaluing foreign money yet.** The use case is there, but no country pack says
  which accounts are revalued as trade and which as financial (ADR 0031), so it refuses every
  business. The pack's choice, with its source, comes first.
- **Opening balances on a customers' or suppliers' account** need a contact, and contacts are not
  over HTTP yet.
- A request is limited to 100 kB, some 400 lines, where the books take 2,000 in a journal.
- `core/ledger` needs Henson's line-by-line review.
- Reports, and a list of journals, are the next PR.
