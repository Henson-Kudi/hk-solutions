# core-worker

Core's worker (ADR 0072): what core does that no request waits for. It is a separate process
from `apps/core`, built and shipped the same way (ADR 0063), and it logs in as core's own role.

It does four things:

| Work             | What                                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------- |
| the outbox relay | Hands each event core's use cases wrote in `core.outbox` to the queue named after its topic.          |
| the cleanup      | Every hour, deletes what can no longer be used (ADRs 0073 and 0074), below.                           |
| the audit check  | Every day, checks every audit chain and saves its head where nobody can change it (ADR 0075).         |
| renewals         | Every 15 minutes, issues renewal charges when they come due and expires those left unpaid (ADR 0077). |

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

## What the audit check does

Every business and every account has a chain of audit events, each holding the hash of the one
before. The chain shows an event that was edited, removed or slipped in, but not one cut off its
end, or a chain rebuilt with fresh hashes. So once a day, and once each time it starts, the worker:

- lists every chain: the businesses in `core.audit_chains` (a row is added with a business's
  first event), the accounts in `core.account_audit_events`, and every chain with a saved head;
- checks each from the head it saved last, and, about once a month per chain (spread by its id),
  from its first event;
- saves the new head of each intact chain that moved, in the bucket `AUDIT_HEADS_BUCKET`, locked
  in compliance mode for 10 years (OHADA AUDCIF art. 24). Nobody can delete or shorten that lock,
  not the AWS account's root user either.

What it logs:

| Line                         | Level | Means                                                                     |
| ---------------------------- | ----- | ------------------------------------------------------------------------- |
| `audit chain broken`         | error | A chain was changed. Someone must look. Its head is not saved again.      |
| `audit heads not write-once` | error | The heads bucket has no Object Lock. Nothing is checked until it has.     |
| `audit chain not checked`    | warn  | A chain could not be read or saved. It is checked on the next run.        |
| `audit chains not checked`   | warn  | The run failed, such as when the store cannot be reached. Tried tomorrow. |
| `audit chains checked`       | info  | The counts: chains, re-read from the start, heads saved, broken, failed.  |

The heads bucket is made by whoever runs the platform, with Object Lock on, and is not the files
bucket. The worker needs `s3:ListBucket`, `s3:GetObject`, `s3:PutObject`, `s3:PutObjectRetention`
and `s3:GetBucketObjectLockConfiguration` on it, and nothing that deletes.

## What renewals do

Every 15 minutes, and once each time it starts, the worker looks at each business whose
subscription needs it (ADR 0077):

- **It finds them in `core.billing_renewals`,** a note per business. Every billing change notes the
  business in the same transaction: starting a subscription, issuing a charge, confirming a payment,
  every change of products, cycle or prices. A business taken by one copy of the worker is skipped by
  the others for an hour.
- **It expires a charge left unpaid** `BILLING_EXPIRY_MARGIN_HOURS` after the charge's own expiry, and
  gives back the credit it had used. The margin lets a payment received in time, but confirmed late,
  still pay it.
- **It issues the renewal charge when the period's lead days begin** (`BILLING_RENEWAL_LEAD_DAYS`),
  while the subscription is paid, not cancelled and within its grace. A renewal that credit covers in
  full is paid at once. It never issues a restart, or a trial's first charge: those are the owner's
  to ask for. It does not remind the business, or charge a saved card, yet.
- **It notes when to look at the business next,** or removes the note when nothing is coming.

What it logs:

| Line                | Level | Means                                                                           |
| ------------------- | ----- | ------------------------------------------------------------------------------- |
| `renewal not done`  | warn  | One business's look failed. Nothing it did is kept; it is looked at in an hour. |
| `renewals not done` | warn  | The businesses due could not be taken at all. Tried on the next pass.           |
| `renewals done`     | info  | After a pass that looked at any: looked at, renewals issued, expired, failed.   |

## How it works

- **It does no work until core's schema has every migration of this release.** It never applies
  one (ADR 0061). It asks again every 5 seconds, and says once in the log that it waits.
- **An event is handed to the queue only while Redis is connected, and within 5 seconds.**
  Otherwise the event stays in the outbox and the relay tries it again later, waiting longer each
  time. Delivery is at least once: a consumer may see an event twice, with the same id.
- Several copies may run at once. Each takes events, rows to delete and files to clear up that the
  others have not locked.
- On SIGTERM it finishes the relay's pass, the cleanup's batch, the audit check's chain and the
  renewal in progress, closes its connections, and ends with 0.

## Running it

```sh
pnpm infra:up
pnpm db:migrate
DATABASE_URL=postgres://hk_core_app:local-core@127.0.0.1:54320/hk \
REDIS_URL=redis://127.0.0.1:63790 \
S3_BUCKET=hk-files S3_REGION=us-east-1 S3_ENDPOINT=http://127.0.0.1:9090 \
S3_ACCESS_KEY_ID=local S3_SECRET_ACCESS_KEY=local AUDIT_HEADS_BUCKET=hk-audit-heads \
BILLING_PRICE_MOVE_NOTICE_DAYS=30 BILLING_RENEWAL_LEAD_DAYS=7 BILLING_CHARGE_VALID_DAYS=7 \
BILLING_EXPIRY_MARGIN_HOURS=48 \
PORT=3200 pnpm nx run core-worker:serve
```

The local object store accepts any key pair. It has no `hk-audit-heads` bucket with Object Lock,
so the audit check logs `audit heads not write-once` and checks nothing, which is what it should
do. To see it work, create that bucket with Object Lock on, with any S3 client. The local store
keeps the setting but does not enforce a lock.

## Configuration

| Variable                                                                                                                  | What                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                                                            | **Holds a password.** As core's own role, `hk_core_app`, like core.                                      |
| `REDIS_URL`                                                                                                               | **May hold a password.** Where core's queues are.                                                        |
| `S3_BUCKET`, `S3_REGION`                                                                                                  | The bucket core's files are in, and its region.                                                          |
| `S3_ENDPOINT`                                                                                                             | Left out for Amazon S3. Set for any other S3-compatible service.                                         |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`                                                                                | **The second is a secret.** Both or neither. Left out, on AWS, the SDK uses the role the worker runs as. |
| `AUDIT_HEADS_BUCKET`                                                                                                      | The bucket, with Object Lock on, that audit heads are saved in. Same region and service as `S3_BUCKET`.  |
| `BILLING_PRICE_MOVE_NOTICE_DAYS`, `BILLING_RENEWAL_LEAD_DAYS`, `BILLING_CHARGE_VALID_DAYS`, `BILLING_EXPIRY_MARGIN_HOURS` | HK's billing settings, the same values as core's. Whole days, the margin in hours. **No default.**       |
| `PORT`, `LOG_LEVEL`, `NODE_ENV`                                                                                           | As every service (`@hk/platform/config`). The port is for health only.                                   |

## Ready and alive

It serves `/health/live`, `/health/ready` and `/metrics`, and nothing else. Nobody sends it
requests.

- `GET /health/live`: 200 while the process works. **This is what to restart it on.**
- `GET /health/ready`: 200 when PostgreSQL answers, the schema is up to date and Redis answers. It
  says whether the worker can work. Not ready is no reason to restart it: it waits, and works
  again when what it needs is back. The object store is not part of it: if the store is down,
  only clearing up files and the audit check fail, and are tried again.

## Tests

```sh
pnpm nx test core-worker
```

`worker.integration.spec.ts` runs the worker on a throwaway schema with a real Redis, and needs
`HK_TEST_DATABASE_URL` and `HK_TEST_REDIS_URL`, and `HK_TEST_S3_ENDPOINT` for clearing up files
and the audit check (after `pnpm infra:up`). `nx test` builds the app first, and `built-app.integration.spec.ts` runs
the built worker as a process.
