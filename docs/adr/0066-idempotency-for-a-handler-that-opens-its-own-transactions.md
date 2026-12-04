# ADR 0066: Idempotency for a handler that opens its own transactions

- **Status:** Accepted
- **Date:** 2026-12-04
- **Decided by:** Henson
- **Relates to:** ADR 0005 (idempotency; this supersedes its "one way only"), ADR 0006
  (idempotency over HTTP; the same), ADR 0004 (tenant isolation), ADR 0065 (where this was found),
  plan section 14 and row 3.11

## Context

ADR 0005 stores a request's response in the same transaction as the work: a handler runs inside
the one transaction that records its key. ADR 0006 puts that behind `@Idempotent()`.

Core's use cases do not fit in one transaction. Starting a subscription reads the price book (a
transaction of no business), reads the business's profile (a transaction of that business), then
writes (another). `platform/db` refuses a transaction of one kind inside one of the other,
because that separation is part of how a business's rows are kept from another's (ADR 0004). So
such a use case could not be called from an `@Idempotent()` route at all.

ADR 0005 had weighed storing the response after the work and rejected it for the gap it leaves.
For one transaction that was right. For a use case that is several, there is no single
transaction to store it in.

Henson decided on 2026-12-04: clients keep one contract on every write (send a key, get the same
answer back), so idempotency gets a second way to run a handler. Its failure-path tests were
merged first (PR 119).

## Decision

### Two ways, and the first stays the rule

- **`execute`, and `@Idempotent()`**, are unchanged: the handler runs inside the transaction
  that records the key. **Use it whenever the work fits in one transaction.** It has no gap.
- **`executeWithOwnTransactions`, and `@Idempotent({ transactions: 'own' })`**: the key is
  claimed, the handler runs with nothing open around it and opens what it needs, and the
  response is stored once it has returned.

### What is the same in both

- The key is checked and claimed the same way, in the same table.
- A repeat of the same request gets the stored response. A different request under the same key
  is a 422, and a repeat while the first is running is a 409.
- A key belongs to the business of the request, or to `public`.
- **A key is one key:** a response stored by either way is replayed by the other.
- The handler runs as the business of the request, so it can open that business's transactions.

### What the second way cannot promise

The work and "this key is done" are not saved together. What follows:

| Event                                                          | Outcome                                                                                                    |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| The handler throws                                             | The key is released at once. **What the handler had already committed stays.**                             |
| The server stops after the work, before the response is stored | The key stays taken until its lease ends (409 meanwhile). Then a retry runs the handler again.             |
| The response cannot be stored (JSON cannot carry it)           | The error reaches the caller, the key is released, the work stays.                                         |
| An attempt outlives its lease and a retry takes over           | When it comes back it is told `LEASE_LOST`. Its work stays. It cannot complete or release the retry's key. |

### So a handler behind it must be safe to run twice

- The second time it finds its work done and says so. **That second answer is then the one
  stored and replayed.**
- Most of core's use cases already are: the ledger answers a repeated `requestId` with the first
  journal, a payment is counted once by its id, onboarding's steps keep what they have.
- **This is checked per route, in review, and by a test of the route that runs it twice.**
  Nothing in the platform can check it.

## Consequences

- The promise to a client is weaker on these routes in one case only: when the first attempt
  failed half-way or the server stopped, the answer to the retry is the use case's answer to a
  repeat, not the answer the first attempt would have given.
- The lease (60 seconds by default) must be longer than the slowest handler, more than before:
  an attempt that outlives it is run again beside itself, and only the use case's own care keeps
  the two apart.
- A route's choice of way is visible where it is declared, and the route-coverage check accepts
  both forms.
- `platform/idempotency` and `platform/nest` change. The 34 and 19 tests of the first way pass
  unchanged.
- ADR 0005's "the alternative not taken" and ADR 0006's "the handler runs inside the transaction
  that records the key" now describe one of two ways. Their status becomes "Partly superseded by
  0066".

## Alternatives considered

- **Mark such routes `@IdempotencyExempt` and let each use case answer a repeat.** Rejected by
  Henson: a client would get a different kind of answer on each route, and every new write would
  have to be checked by hand with nothing stored.
- **Let a system transaction open inside a tenant one.** Rejected: the refusal is part of the
  isolation of ADR 0004, and the use cases would still be several transactions.
- **Rewrite the use cases to fit one transaction.** Rejected: it would change eleven services,
  reviewed and tested as they are, to suit one decorator.
- **Store the response inside the use case's last transaction**, through a hook it calls.
  Rejected: every use case would have to know about HTTP idempotency, and "the last transaction"
  is not always the one that matters.
- **Remember a failed attempt, and answer its retry with the failure.** Rejected: a retry after a
  failure is exactly what the key is for.
