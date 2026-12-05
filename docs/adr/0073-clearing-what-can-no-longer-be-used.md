# ADR 0073: Clearing what can no longer be used

- **Status:** Accepted
- **Date:** 2026-12-05
- **Decided by:** Henson
- **Relates to:** ADR 0006 (idempotency key cleanup), ADR 0014 (file storage), ADR 0017 (identity
  sessions), ADR 0018 (passkeys), ADR 0072 (the core worker), plan row 3.11

## Context

Several of core's tables gain a row whenever someone signs in or retries a write, and nothing
deleted those rows. ADRs 0006, 0017 and 0018 each left the job of deleting them to the core
worker, in row 3.11:

- **one-time codes** (`otp_challenges`): a code works for 10 minutes. The resend limits count
  the codes sent in the last 10 minutes, and nothing else reads a code row;
- **passkey challenges**: a challenge works for 5 minutes;
- **token pairs** (`session_token_pairs`): each refresh adds one, about one per 15 minutes of use,
  so a session used every day gains about a thousand a month;
- **sessions**: one per sign-in. A session ends when it is signed out, or when nobody uses it for
  longer than a refresh token lives (30 days);
- **idempotency keys**: a key's answer can be replayed for 24 hours. `platform/idempotency`
  already has `purge()`, written and reviewed in plan row 1.4.

**A replaced token pair still matters after its refresh token stops working.** A refresh token
that comes back after it was replaced means two parties hold it, so core ends the session
(`reuse_detected`, ADR 0017). Core can only tell that a token is an old one if the old pair is
still there. Without the pair, the token is refused as unknown and the session goes on.
Deleting a pair never lets anyone in. What it loses is that alarm.

Files nobody holds (ADR 0014) need the object store as well as the database. They come in the
next PR.

## Decision

### How long each is kept

Henson chose the balanced option on 2026-12-05. The numbers are `IDENTITY_RETENTION` in
`core/identity/domain`:

| What                                     | Deleted                                         |
| ---------------------------------------- | ----------------------------------------------- |
| a one-time code, used or not             | 1 day after it expired                          |
| a passkey challenge                      | 1 day after it expired                          |
| a replaced token pair                    | 30 days after its refresh token stopped working |
| a signed-out session, with all its pairs | 90 days after it was signed out                 |
| an unused session, with all its pairs    | 90 days after its refresh token stopped working |
| an idempotency key                       | when its `expires_at` has passed (ADR 0006)     |

- A session's **current** pair is never deleted on its own. It goes with its session.
- An unused session is deleted only when **none** of its refresh tokens worked in the last 90
  days, whatever its last use says.
- The audit trail keeps the sign-ins and sign-outs themselves. Sessions are not the record of
  who signed in when.

So a refresh token that comes back still ends the session as stolen for 60 days after it was
issued, which is at least 30 days after it was replaced.

### The jobs

`createPgIdentityCleanup` (`core/identity/infra-pg`) makes one job per kind of row. The worker adds
the idempotency keys' job, built from `createIdempotencyCleanup`, which is not changed.

- **Each call deletes one batch, oldest first, in one statement.** Its inner query locks the
  batch with `FOR UPDATE SKIP LOCKED`. Two workers sweeping at once each take what the other has
  not locked, and neither waits.
- Codes, challenges, pairs and keys go 1000 at a time. **Sessions go 100 at a time**, because each
  one takes its pairs with it.
- A signed-out session and an unused one are two jobs, each with its own index.

### The sweeper

The worker runs the jobs one after the other, then waits an hour, then runs them again.

- Each job runs batch after batch until a batch is not full, **at most 100 batches in one pass**.
  What is left waits for the next pass, so one pass ends soon even after a long stop.
- A job that fails is logged (`cleanup failed`, a warning) and tried again next pass. The other
  jobs still run.
- What was deleted is logged per job (`cleanup deleted rows`): a name and a count, never a row.
- No pass runs while the schema is older than the code. The worker says so once.
- On a stop it finishes the batch in progress and starts no other.

### Indexes

Migration `0002_add_cleanup_indexes` adds four, so that the sweeps find their rows without reading
whole tables:

- the codes' expiry;
- the signed-out sessions' sign-out time (partial: signed out only);
- the other sessions' last use (partial: not signed out only);
- the replaced pairs' refresh expiry (partial: replaced only).

The passkey challenges and the idempotency keys already had theirs.

## Consequences

- **Old refresh tokens stop raising the alarm.** A refresh token issued more than 60 days ago is
  refused as unknown rather than ending the session. The thief gets nothing either way.
- **Support cannot see a session more than 90 days after it ended.** The audit trail is what
  answers "who signed in when".
- **Each index is built inside the migration's transaction.** That is quick while the tables are
  small, and they are small now. An index added later to a large table needs
  `CREATE INDEX CONCURRENTLY`, which cannot run inside a transaction. The migration runner (ADR 0061) does not support that yet.
- **The hour is a constant, not a setting.**

## Not decided here

- **Files nobody holds**, ADR 0014: the next PR. It gives the worker access to the object store.
- **The outbox and inbox.** Published outbox rows and processed inbox rows also grow forever.
  Their retention touches `platform/outbox` and `platform/inbox`, which are safety nets, so it
  gets its own PR, tests first, after the renewals.
- **Invites**: ADR 0021 left a retention rule for settled invites undecided, and so does this ADR.
- **Metrics** for what was deleted: the log has the counts for now.
