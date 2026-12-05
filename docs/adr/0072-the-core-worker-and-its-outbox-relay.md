# ADR 0072: The core worker, and its outbox relay

- **Status:** Accepted
- **Date:** 2026-12-05
- **Decided by:** Henson
- **Relates to:** ADR 0003 (platform libs: outbox and queue), ADR 0061 (how migrations are run),
  ADR 0063 (how a server app is built), ADR 0064 (core is put together in one lib), ADR 0065 (the
  frame of a server), plan row 3.11

## Context

Row 3.11 brings `apps/core-worker`: what core does that no request waits for. The plan lists the
outbox relay, clearing what has expired (one-time codes, sessions, challenges, files nobody
holds), checking the audit trail's chain (ADR 0013), and renewals.

This ADR settles the worker's frame and its first job, the outbox relay. The other jobs follow,
each in its own PR. Renewals are a money path, so their failure-path tests come first.

The relay itself is written (`platform/outbox`, plan row 1.4). It takes due events with
`FOR UPDATE SKIP LOCKED` and hands each to the queue **inside that transaction**, so that two
relays never take the same event. This is where its runner, its connections and its stop are
decided.

## Decision

### A process of its own, framed like every server

- `apps/core-worker`, built and put in an image like the others (ADR 0063). It carries core's
  migrations, to compare the schema with.
- It logs in as core's own role, `hk_core_app`, like `apps/core`.
- **Nest is its frame** (ADR 0065): the log, health and metrics, and a clean stop on SIGTERM. The
  work is plain code, started once the app is up, and stopped first when it is told to stop.
- **It serves `/health/live`, `/health/ready` and `/metrics`, and nothing else.** Nobody sends it
  requests, so it has no guard for internal tokens. A test checks that Nest serves those two
  controllers and no other, so a route cannot be added without that test being changed.

### No work before the schema is up to date

- The worker never applies a migration (ADR 0061). It asks whether the schema has every
  migration of this release, with the check `apps/core` uses, and starts the relay only then.
- Until then it asks again every 5 seconds, and says once in the log that it waits.
- **The check moves from `apps/core` to `platform/db`**, unchanged apart from naming who asks: one
  app may not import another. Every service's worker will need it.

### An event is handed over while Redis is connected, and within 5 seconds

The relay holds a transaction, and its locks, while it hands an event over. So a hand-over must
always end, and soon. Read in the installed BullMQ (6.7), two cases do not:

- before its first connection, the queue waits for Redis with no limit;
- a connection made for queue workers waits for Redis on every command, for as long as it takes.

So:

- **while the connection to Redis is not up, no event is handed over**: the publish fails at once;
- **no hand-over may take longer than 5 seconds**;
- **the queue is given a connection that gives up on a command** (purpose `commands` in
  `platform/redis`). BullMQ allows that for a producer. Only its workers need the other kind.

A failed publish leaves the event in the outbox. The relay tries it again later, waiting longer
each time, up to 5 minutes, as `platform/outbox` already does. An event whose hand-over timed out
may still reach the queue. It is then published again with the same id, which delivery at least
once allows for: consumers record what they have seen (`platform/inbox`).

### Ready says whether it can work; alive is what to restart it on

- Ready: PostgreSQL answers, the schema is up to date, Redis answers.
- Alive: the process works. An orchestrator restarts the worker on this one only. A worker that is
  not ready waits, and works again when what it needs is back. Restarting it would change
  nothing.

### Stopping

On SIGTERM: stop waiting for the schema, or let the pass in progress finish (each hand-over ends
within 5 seconds); then close the queues, Redis and the database; end with 0.

## Consequences

- Several copies of the worker may run at once. Each takes the events the others have not locked.
- **No consumer of core's events exists yet.** The events core owes (ADR 0025, 0028, 0030) come with
  plan row 3.11 (j). Until a consumer starts, a queue keeps what it is given.
- The worker counts nothing in its metrics yet beyond what every server has: how many events are
  published, fail or wait is for a later PR, with the dashboards.
- The comment in `platform/outbox` that asked for a connection made for queue workers is corrected.
  The guard itself lives in the worker. When a product's worker needs it too, it moves into
  `platform/outbox`, tests first, as that lib is a money path.
- The worker is not in the Compose stack yet: that is plan row 3.11 (h).

## Alternatives considered

- **Run the relay inside `apps/core`.** Rejected: core's copies are scaled to the requests they
  answer, and the plan gives core a worker. A stop of the server would also wait for the relay.
- **A plain Node HTTP server for health, without Nest.** Rejected: one frame for every server is
  worth more than the little it costs here, and the jobs to come share it.
- **Let the queue wait for Redis.** Rejected: the relay would hold its transaction and locks open
  for as long as Redis is away, and a stop would wait as long.
- **Start the relay whatever the schema.** Rejected: the code may expect tables or columns the
  migrator has not made yet.
- **Restart the worker when it is not ready.** Rejected: above.
