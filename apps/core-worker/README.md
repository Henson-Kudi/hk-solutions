# core-worker

Core's worker (ADR 0072): what core does that no request waits for. It is a separate process
from `apps/core`, built and shipped the same way (ADR 0063), and it logs in as core's own role.

So far it does two things:

| Work             | What                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------- |
| the outbox relay | Hands each event core's use cases wrote in `core.outbox` to the queue named after its topic. |
| the cleanup      | Every hour, deletes what can no longer be used (ADRs 0073 and 0074), below.                  |

To come, each in its own PR (plan row 3.11): checking the audit trail's chain, and renewals.

## What the cleanup deletes

| What                                      | Deleted                                          |
| ----------------------------------------- | ------------------------------------------------ |
| a one-time code, used or not              | 1 day after it expired                           |
| a passkey challenge                       | 1 day after it expired                           |
| a replaced token pair                     | 30 days after its refresh token stopped working  |
| a signed-out session, with all its pairs  | 90 days after it was signed out                  |
| an unused session, with all its pairs     | 90 days after its refresh token stopped working  |
| an idempotency key                        | once its replay is no longer promised (24 hours) |
| an upload that never ended, and its bytes | 1 day after it began                             |
| the bytes of a removed file that stayed   | 1 hour after it was removed                      |
| the bytes of a failed upload that stayed  | at once                                          |

Each job deletes in batches, oldest first, and skips rows another copy of the worker holds. One
pass deletes at most 100 batches per job; the rest waits an hour. The log says, per job, how many
rows went (`cleanup deleted rows`) or why a job failed (`cleanup failed`).

Files (ADR 0074) are found through `core.file_cleanups`, a note written with each upload and
removal. Each file's own record, read inside its business, decides what is done: a stored file is
never touched. A file whose bytes cannot be removed is tried again an hour later.

## How it works

- **It does no work until core's schema has every migration of this release.** It never applies
  one (ADR 0061). It asks again every 5 seconds, and says once in the log that it waits.
- **An event is handed to the queue only while Redis is connected, and within 5 seconds.**
  Otherwise the event stays in the outbox and the relay tries it again later, waiting longer each
  time. Delivery is at least once: a consumer may see an event twice, with the same id.
- Several copies may run at once. Each takes events, rows to delete and files to clear up that the
  others have not locked.
- On SIGTERM it finishes the relay's pass and the cleanup's batch in progress, closes its
  connections, and ends with 0.

## Running it

```sh
pnpm infra:up
pnpm db:migrate
DATABASE_URL=postgres://hk_core_app:local-core@127.0.0.1:54320/hk \
REDIS_URL=redis://127.0.0.1:63790 \
S3_BUCKET=hk-files S3_REGION=us-east-1 S3_ENDPOINT=http://127.0.0.1:9090 \
S3_ACCESS_KEY_ID=local S3_SECRET_ACCESS_KEY=local \
PORT=3200 pnpm nx run core-worker:serve
```

The local object store accepts any key pair.

## Configuration

| Variable                                   | What                                                                                                     |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                             | **Holds a password.** As core's own role, `hk_core_app`, like core.                                      |
| `REDIS_URL`                                | **May hold a password.** Where core's queues are.                                                        |
| `S3_BUCKET`, `S3_REGION`                   | The bucket core's files are in, and its region.                                                          |
| `S3_ENDPOINT`                              | Left out for Amazon S3. Set for any other S3-compatible service.                                         |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | **The second is a secret.** Both or neither. Left out, on AWS, the SDK uses the role the worker runs as. |
| `PORT`, `LOG_LEVEL`, `NODE_ENV`            | As every service (`@hk/platform/config`). The port is for health only.                                   |

## Ready and alive

It serves `/health/live`, `/health/ready` and `/metrics`, and nothing else. Nobody sends it
requests.

- `GET /health/live`: 200 while the process works. **This is what to restart it on.**
- `GET /health/ready`: 200 when PostgreSQL answers, the schema is up to date and Redis answers. It
  says whether the worker can work. Not ready is no reason to restart it: it waits, and works
  again when what it needs is back. The object store is not part of it: if the store is down,
  only clearing up files fails, and is tried again.

## Tests

```sh
pnpm nx test core-worker
```

`worker.integration.spec.ts` runs the worker on a throwaway schema with a real Redis, and needs
`HK_TEST_DATABASE_URL` and `HK_TEST_REDIS_URL`, and `HK_TEST_S3_ENDPOINT` for clearing up files
(after `pnpm infra:up`). `nx test` builds the app first, and `built-app.integration.spec.ts` runs
the built worker as a process.
