# @hk/platform/idempotency

Makes a write happen at most once per `Idempotency-Key`.

This is a money path (plan row 1.4 ⚑). The tests in `idempotency.spec.ts` and
`idempotency-own-transactions.spec.ts` were written and reviewed before the implementation and are
the contract: they must not be changed to make code pass. See ADR 0005 and ADR 0066.

Changes here need Henson's line-by-line review.

## The contract

`idempotency.execute({ key, operation, request }, handler)`:

| Situation                                        | Result                                                                       |
| ------------------------------------------------ | ---------------------------------------------------------------------------- |
| No key                                           | 400 `IDEMPOTENCY_KEY_MISSING`. Handler does not run.                         |
| Key empty, over 255 characters, or not ASCII     | 400 `IDEMPOTENCY_KEY_INVALID`.                                               |
| First use                                        | Handler runs once. Its response is stored.                                   |
| Same key, same request, completed                | Stored response, `replayed: true`. Handler does not run.                     |
| Same key, first request still running            | 409 `IDEMPOTENCY_IN_FLIGHT`.                                                 |
| Same key, different operation or request         | 422 `IDEMPOTENCY_KEY_REUSED`, also while the first is in flight.             |
| Handler throws                                   | Its transaction rolls back, nothing is stored, the key can retry.            |
| Process dies after commit, before answering      | The retry gets the committed response. Handler does not run again.           |
| Attempt outlives its lease and another took over | The old attempt fails with 409 `IDEMPOTENCY_LEASE_LOST` and commits nothing. |

Three points behind that table:

- **The response is stored in the same transaction as the business change.** That is what makes
  "committed but no answer" recoverable without a second execution.
- **Keys are scoped** to the tenant and business of the request, or to "public" before sign-in.
- **Only a hash of the request is stored**, never the request.

## A handler that opens its own transactions

`idempotency.executeWithOwnTransactions({ key, operation, request }, handler)` is for a use case
that cannot fit in one transaction: it reads and writes in several, one after the other, of both
kinds (ADR 0066). The key is claimed, the handler runs with nothing open around it, and its
response is stored once it has returned.

**Use `execute` whenever the work fits in one transaction.** This way gives up what makes
`execute` safe: the work and "this key is done" are not saved together.

| Situation                                                  | Result                                                                                                     |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| No key, bad key, repeat, in flight, different request      | As `execute`. A key is one key: either way replays what the other stored.                                  |
| Handler throws                                             | The key is released at once. **What the handler had already committed stays.**                             |
| Server stops after the work, before the response is stored | The key stays taken until its lease ends (409 meanwhile). Then a retry **runs the handler again**.         |
| Response cannot be stored                                  | The error reaches the caller, the key is released, the work stays.                                         |
| Attempt outlives its lease and another took over           | 409 `IDEMPOTENCY_LEASE_LOST` when it returns. Its work stays. It cannot touch the key its successor holds. |

**So the handler must be safe to run twice:** the second time it finds its work done and says so,
and that answer is the one stored from then on. Nothing here can check that. Each route that uses
this has a test that runs it twice.

## Cleanup

`createIdempotencyCleanup({ database, table }).purge()` deletes keys past their retention, oldest
first, one batch per call, and returns the count. Call it from a scheduled job, again while it
returns a full batch.

- A key still in flight with a live lease is never deleted.
- A purged key counts as never used.

## Over HTTP

`@Idempotent()`, `@Idempotent({ transactions: 'own' })`, `@IdempotencyExempt(reason)` and the
interceptor are in `@hk/platform/nest`. See ADR 0006 and ADR 0066.

## Tests

```sh
pnpm infra:up
HK_TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54320/hk pnpm nx test platform-idempotency
```
