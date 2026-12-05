# ADR 0075: Checking the audit chains, and keeping their heads write-once

- **Status:** Accepted
- **Date:** 2026-12-05
- **Decided by:** Henson
- **Relates to:** ADR 0013 (the audit hash chain), ADR 0023 (account chains), ADR 0072 (the core
  worker), ADR 0074 (a global directory table), plan row 3.11

## Context

Each business, and each account, has an audit chain: every event carries the hash of its content
and of the event before it (ADR 0013). Checking a chain shows an event edited, removed or put in.

ADR 0013 left two things it cannot show, and gave the answer to the core worker:

- **the end cut off**: the last events deleted;
- **the chain rebuilt** from some point, with fresh hashes that all link up.

Both need a head, the last event's sequence and hash, saved where whoever can write to the
database cannot. A later check then asks whether the chain still passes through it.

Two more facts shape the check:

- **The worker cannot list the businesses.** `businesses` and `audit_events` are behind
  row-level security (ADR 0004), and no global table names every business. Account chains are in
  `account_audit_events`, which is already global.
- **Reading every chain from its first event every day grows for ever.** The trail is never
  deleted.

## Decision

Henson decided each point below on 2026-12-05.

**1. Heads are saved in a separate S3 bucket with Object Lock in compliance mode, locked for ten
years.**

- In compliance mode nobody can change or delete a locked object until its lock ends, not even
  AWS's root user, and the lock cannot be shortened.
- Ten years is the longest rule among the first countries: OHADA's Uniform Act on accounting
  (2017), article 24, keeps « les livres comptables … ainsi que les pièces justificatives »
  (the books and their supporting documents) « pendant dix ans » (for ten years).
- The worker writes a new head only when a chain moved, so a quiet chain costs nothing.
- **Before it checks anything, the worker asks whether the bucket is write-once.** If it is not,
  the run fails with `AUDIT_HEADS_NOT_WRITE_ONCE`, checks nothing and saves nothing: a head that
  can be rewritten proves nothing.

**2. Every chain is checked once a day, from its last saved head.**

- The event at the saved head must still be there, with the same hash. Otherwise the chain was
  cut off or rebuilt (`head`); if it has no events left at all, it is `missing`.
- Then every event after the head is checked, as ADR 0013 does: content against hash, the link to
  the event before, the sequence, and the chain it belongs to.
- **A chain found broken never has its head saved.** It is reported again on each run until
  someone deals with it, and the last good head stays the one it is compared with.
- **One broken or unreadable chain does not stop the others.** A chain that cannot be read, or
  whose head cannot be saved, is a failure, tried again on the next run.

**3. Each chain is also read again from its first event about once a month.** The day is chosen
by its id, so that about one chain in thirty is re-read each day and the work stays even. That
finds an old event whose content was edited and its hash left as it was, which a check from the
head does not read. A chain with no saved head yet is read from its first event too.

**4. The chains to check are listed from a new global table, `audit_chains`, and from the vault.**

- **The table.** `audit_chains` holds a business's tenant and id and nothing else, like
  `user_businesses` (ADR 0020) and `file_cleanups` (ADR 0074). It is written in the same
  transaction as the business's first audit event.
- **The vault.** The worker also lists every chain that has a saved head, so a chain whose rows
  and directory row are all gone is still checked, and reported as `missing`.
- **Account chains** are listed from `account_audit_events`.

**5. Tests first, two PRs.** This PR has the contract: the rules, the ports, a stub that answers
`AUDIT_CHECK_NOT_IMPLEMENTED`, in-memory stand-ins, and the failure-path tests, each `it.failing`.
The next PR builds the check, the table and its migration, the S3 vault and the worker's daily
run, and turns each test into `it` without changing anything else in it.

## What it cannot show

- **Anything done after the last check and before the next**, if it leaves a chain that links up:
  new events cut off, or events after the head rebuilt with fresh hashes. Those look like new
  events. The window is one day.
- **An old event edited, its hash left alone**, until the chain's re-read day: up to a month.
- **A chain that never had a head saved**, if its rows and its directory row are deleted before
  the first check.

## Consequences

- A cut-off end or a rebuilt chain is found within a day of the next check, and an edited old
  event within a month. The heads that prove it cannot be removed for ten years.
- The bucket must be created with Object Lock on, as a deploy step; it cannot be turned on for a
  bucket that exists without it. The local S3Mock stores the setting but does not enforce it:
  only AWS shows that a head cannot be deleted.
- Each business's first audit event writes one more row, `audit_chains`, in the transaction it
  already has.
- A daily S3 write for each chain that moved, and a read of its latest head. Small.
- How a broken chain is reported (the log line, a metric, an alert) is decided with the worker's
  run in the next PR.
