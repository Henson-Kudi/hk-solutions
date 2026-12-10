# ADR 0078: How long the outbox and the inbox keep their rows

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decided by:** Henson
- **Relates to:** ADR 0005 (idempotency, outbox and inbox), ADR 0072 (the core worker), ADR 0073
  (clearing what can no longer be used), plan row 3.11

## Context

Every service has an `outbox` and an `inbox` in its own schema (ADR 0005), and both only grow:

- **The outbox** keeps every event the service announced, with its payload, after the relay has
  published it.
- **The inbox** keeps one row per event a consumer has applied: the consumer's name, the event's id
  and when it arrived. It is what makes an event delivered twice apply once.

ADR 0073 left their retention to its own PR, tests first, because both tables are safety nets.

Two facts tie the numbers together.

- **An event can be delivered again** after its first delivery:
  - within seconds, when the relay stops between publishing and marking;
  - within hours, as the queue's retries;
  - or much later, when someone replays events from the outbox on purpose, to rebuild a consumer
    after a bug.

  A replay can send any event the outbox still holds.

- **A consumer that has forgotten an event applies it again.** For a consumer such as the posting
  engine, that is a double posting.

So the inbox must remember an event at least as long as the outbox keeps it.

## Decision

Henson decided on 2026-12-10.

**1. A published event is kept 30 days after it was published, then deleted.**
`OUTBOX_RETENTION_DAYS = 30`, in `platform/outbox`. That leaves a month to notice a broken consumer
and replay what it missed.

**2. An event not yet published is never deleted,** however old. It is what the relay still has to
deliver; one that keeps failing is a problem to look at, not to clear away.

**3. A consumer remembers an applied event 60 days after it arrived, then forgets it.**
`INBOX_RETENTION_DAYS = 60`, in `platform/inbox`: twice the outbox's, so a replay of the oldest
event the outbox still holds is recognised as a duplicate, with a month to spare.

**4. The worker deletes them with its hourly cleanup (ADR 0073),** as two more jobs, after the
idempotency keys. Like those:

- **in batches of 1 000, oldest first;**
- **two workers never delete the same row:** each batch skips rows another worker holds;
- **a row exactly at its limit is deleted:** a published event at 30 days to the millisecond, and an
  inbox row at 60 days.

Each service's own worker clears its own schema the same way; core's is the first.

**5. Tests first, two PRs.** This PR has:

- the contract: `createOutboxCleanup` and `createInboxCleanup`, as stubs that answer
  `OUTBOX_CLEANUP_NOT_IMPLEMENTED` and `INBOX_CLEANUP_NOT_IMPLEMENTED`;
- the two numbers;
- the failure-path tests on PostgreSQL, each `it.failing`.

The next PR builds the deletes and the indexes they need, with core's migration, and adds the jobs
to the worker. It turns each test into `it` without changing anything else in it.

## Consequences

- **A replay is possible for 30 days.** An event published longer ago than that cannot be replayed
  from the outbox; it must be rebuilt from the data it describes.
- **Replaying from the outbox is safe for 60 days after a consumer applied an event.** Anything
  replayed from a backup older than that must be deduplicated by other means first.
- **An inbox kept for less time than the outbox would be a bug.** The worker's tests check that the
  two numbers keep that order.
- **Two indexes:**
  - on the outbox's `published_at`, for published rows only;
  - on the inbox's `received_at`.

  Without them each batch would read the whole table.
