# ADR 0104: The chart of accounts over HTTP

- **Status:** Accepted
- **Date:** 2026-12-12
- **Decided by:** Henson set the order of work (core first). The points marked _proposed_ are
  defaults put forward in this PR, for Henson to confirm or change at review.
- **Relates to:** ADR 0027 and ADR 0028 (the chart's rules and use cases), ADR 0098 (the chart is
  made while a business is set up), ADR 0099 (the audit trail connected part by part)

## Context

A business got its chart while it was set up, and could then neither see it nor change it. Changes
to a chart were not recorded: the assembly gave the use cases no audit trail.

## Decision

- **Routes**, under `/accounts`, a new prefix of the `business` kind:

  | Route                                               | Needs              |
  | --------------------------------------------------- | ------------------ |
  | `GET /accounts`                                     | `accounts:view`    |
  | `POST /accounts`                                    | `accounts:create`  |
  | `PATCH /accounts/:accountId`                        | `accounts:update`  |
  | `DELETE /accounts/:accountId`                       | `accounts:archive` |
  | `POST /accounts/:accountId/archive`, and `/restore` | `accounts:archive` |
  | `PUT /accounts/roles/:role`                         | `accounts:update`  |
  | `POST /accounts/import/preview`                     | `accounts:create`  |

- **Making a chart stays in the set-up** (`POST /onboarding/books`). The preview is here: it says
  which roles a file leaves without an account, and stores nothing, so it needs no
  `Idempotency-Key`.
- **A change names its branch in the address** (`?branchId=`). Someone limited to branches must
  name one of theirs; left out, the person acts for the whole business, as ADR 0028 has it.
- **Changing an account needs the version that was read** _(proposed)_. Two people editing one
  account do not undo each other unseen: the second is refused with 409 and reads it again.
- **No step-up** _(proposed)_. Nothing here removes money or history: an account with postings is
  never deleted, one with a balance is never archived, and a takeover posts a journal.
- **A refusal has one kind, whoever gives it.** The rules called every refusal a wrong value (422),
  while storage called the same codes conflicts. Now a sound request that the chart does not allow
  is a 409, a branch acting beyond itself a 403, a missing account a 404, and a wrong value a 422.
  The codes and the rules are unchanged.
- **Changes go in the business's audit trail**, with codes and never names.

## Consequences

- A role held by an account of the country's chart cannot be moved by hand: those accounts are
  locked (ADR 0027). The route serves charts a business imported. To use another bank account for
  the role, a business on the country's chart adds one beneath the locked one, which takes over.
- `core/accounts` needs Henson's line-by-line review.
- The whole chart is answered at once: at most 5,000 accounts, and a few hundred as a rule.
