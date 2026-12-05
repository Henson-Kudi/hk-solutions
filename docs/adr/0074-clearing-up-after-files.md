# ADR 0074: Clearing up after files

- **Status:** Accepted
- **Date:** 2026-12-05
- **Decided by:** Henson
- **Relates to:** ADR 0004 (tenant isolation), ADR 0014 (file storage), ADR 0020
  (`user_businesses`, a global directory table), ADR 0072 (the core worker), ADR 0073 (the
  cleanup), plan row 3.11

## Context

A file is two things kept in two places: its record, in `core.files`, and its bytes, in the
object store (ADR 0014). They cannot change in one transaction, and a transaction must never wait
on the object store. So a crash, or a store that is down, can leave one without the other:

- **an upload that never ended.** The record is written as `pending` before the bytes are sent.
  If the process dies while they are sent, the record stays `pending` for ever, and some or all
  of the bytes may be in the store;
- **an upload that failed, whose bytes could not be removed.** The record is discarded, and the
  bytes stay;
- **a removal whose bytes stayed.** The record is marked `deleted` first, so that the file is
  gone as far as anyone can tell, and then the bytes are removed. If that fails, they stay.

Nobody can reach such bytes, but they are kept, and paid for, for ever. ADR 0014 left clearing
them to core's worker.

**The worker cannot find them by itself.** `core.files` is behind row-level security: a
transaction sees one business's files, and only once that business is chosen. Even the system
transaction does not see past the policy (ADR 0004). A sweep across every business needs to know
where to look first. Listing the object store and comparing it with the records would be slow,
would cost a request per thousand objects, and would still need to read every business's records.

## Decision

**1. A global directory table, `core.file_cleanups`, says which files may need clearing up.**
Like `user_businesses` (ADR 0020), it is outside row-level security on purpose, and holds the
least that says where to look: the file's id, its tenant and business, why (`upload` or
`removal`), when to look (`due_at`), and how many attempts have failed. No name, no object key,
no type. It is on `CORE_GLOBAL_TABLES` and the tenancy check exempts it; `files` is not and must
never be.

- **It is written in the same tenant transaction as the record change it goes with,** and only
  for that business: the adapter refuses any scope but the transaction's own, and an upsert never
  moves a note from one business to another. A record and its note are never one without the
  other.
- **It only says where to look.** The business's own record, read inside that business, decides
  what is done. The note never removes anything a record still holds.

| When                                     | Note                                |
| ---------------------------------------- | ----------------------------------- |
| an upload begins (record `pending`)      | `upload`, due 1 day later           |
| the upload is stored                     | dropped, with `markStored`          |
| the upload fails, its bytes removed      | dropped, with the record            |
| the upload fails, its bytes could not go | `removal`, due at once              |
| a file is removed (record `deleted`)     | `removal`, due 1 hour later         |
| its bytes are removed                    | dropped (if that fails, it is kept) |

**2. An upload still `pending` after 1 day is abandoned.** Henson chose 1 day on 2026-12-05. No
upload takes that long; the largest file allowed is 50 MB.

**3. The worker's job, `orphaned files`, runs with the cleanup's other jobs** (ADR 0073): every
hour, in batches of 100, at most 100 batches per pass. For each note that is due:

- **it takes it on a 10-minute lease.** One statement picks the due notes, oldest first, skipping
  those another copy of the worker has locked (`FOR UPDATE SKIP LOCKED`), and moves each one's
  due time to the end of the lease. Two copies never take the same note;
- **it reads the record inside the business** and decides:
  - stored: the file is in use. The note is dropped, and **nothing is removed, whatever the note
    says**;
  - pending, noted as an upload: the record is discarded, and the note becomes a removal, in the
    same transaction. **The record goes before the bytes.** An upload that still ends after this
    finds no record when it marks the file stored, so it fails, and notes its bytes for removal
    again first: the worker may already have removed the old ones and dropped the note;
  - pending, noted as a removal (it should not happen): it is noted again as an upload, due a day
    after the record was made;
  - deleted or gone: the bytes are removed, then the note is dropped. **The note is dropped only
    once the bytes are gone.** Removing bytes that are already gone is not an error;
- **a note that fails is tried again an hour later,** with its attempts counted. The others in the
  batch are still settled, and the job then fails with `FILE_CLEANUP_INCOMPLETE`, which the
  sweeper logs as `cleanup failed`.

The object key is worked out from the business and the file's id (`objectKeyFor`), so the bytes
can be removed when the record is already gone.

**4. The worker reaches the object store with `S3_BUCKET`, `S3_REGION`, and optionally
`S3_ENDPOINT` and a key pair** (`S3_ACCESS_KEY_ID` with `S3_SECRET_ACCESS_KEY`, both or neither).
Henson chose on 2026-12-05 to make the key pair optional: on AWS the worker runs with no
long-lived key, and the SDK finds the credentials of the role it runs as. `createS3Client` follows
the same rule. The secret is never logged.

## Consequences

- Bytes nobody can reach are removed within about an hour of being left (a day, for an upload that
  never ended). Nothing a stored record holds is ever removed: the record decides, and it is read
  inside its business.
- Row-level security stays whole. The one global table holds no name, key or content.
- Every upload and every removal writes one more row, in the transaction it already had, and an
  upload that ends deletes it again. The table holds only files in flight and files waiting to be
  cleared, and an index on `(due_at, file_id)` keeps the sweep's query small.
- **An upload slower than a day fails.** It finds its record discarded, and its bytes are removed
  within the hour. That is wanted.
- A note whose bytes cannot be removed is tried every hour for ever, and its failures are counted
  in `attempts`, for an alert to be set on later.
- The worker now needs the object store. A wrong bucket or region does not stop it: the job fails,
  is logged, and the other jobs and the relay go on.
- Migration `0003_add_file_cleanups` adds the table and its index, and nothing else.
