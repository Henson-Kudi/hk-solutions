# core-worker

Core's worker (ADR 0072): what core does that no request waits for. It is a separate process
from `apps/core`, built and shipped the same way (ADR 0063), and it logs in as core's own role.

So far it does one thing:

| Work             | What                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------- |
| the outbox relay | Hands each event core's use cases wrote in `core.outbox` to the queue named after its topic. |

To come, each in its own PR (plan row 3.11): clearing what has expired (one-time codes, sessions,
challenges, idempotency keys, files nobody holds), checking the audit trail's chain, and renewals.

## How it works

- **It does no work until core's schema has every migration of this release.** It never applies
  one (ADR 0061). It asks again every 5 seconds, and says once in the log that it waits.
- **An event is handed to the queue only while Redis is connected, and within 5 seconds.**
  Otherwise the event stays in the outbox and the relay tries it again later, waiting longer each
  time. Delivery is at least once: a consumer may see an event twice, with the same id.
- Several copies may run at once. Each takes events the others have not locked.
- On SIGTERM it finishes the pass in progress, closes its connections, and ends with 0.

## Running it

```sh
pnpm infra:up
pnpm db:migrate
DATABASE_URL=postgres://hk_core_app:local-core@127.0.0.1:54320/hk \
REDIS_URL=redis://127.0.0.1:63790 PORT=3200 pnpm nx run core-worker:serve
```

## Configuration

| Variable                        | What                                                                   |
| ------------------------------- | ---------------------------------------------------------------------- |
| `DATABASE_URL`                  | **Holds a password.** As core's own role, `hk_core_app`, like core.    |
| `REDIS_URL`                     | **May hold a password.** Where core's queues are.                      |
| `PORT`, `LOG_LEVEL`, `NODE_ENV` | As every service (`@hk/platform/config`). The port is for health only. |

## Ready and alive

It serves `/health/live`, `/health/ready` and `/metrics`, and nothing else. Nobody sends it
requests.

- `GET /health/live`: 200 while the process works. **This is what to restart it on.**
- `GET /health/ready`: 200 when PostgreSQL answers, the schema is up to date and Redis answers. It
  says whether the worker can work. Not ready is no reason to restart it: it waits, and works
  again when what it needs is back.

## Tests

```sh
pnpm nx test core-worker
```

`worker.integration.spec.ts` runs the worker on a throwaway schema with a real Redis, and needs
`HK_TEST_DATABASE_URL` and `HK_TEST_REDIS_URL` (after `pnpm infra:up`). `nx test` builds the app
first, and `built-app.integration.spec.ts` runs the built worker as a process.
