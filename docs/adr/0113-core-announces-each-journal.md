# ADR 0113: Core announces each journal it posts

- **Status:** Accepted
- **Date:** 2026-12-17
- **Decided by:** Henson, on 2026-12-17
- **Relates to:** ADR 0030 (the ledger's use cases and storage: its open item
  `core.journal.posted`), ADR 0025 and ADR 0028 (events owed for tenancy and the chart), ADR 0072
  (core-worker's outbox relay), ADR 0078 (outbox retention)

## Context

Products never write to the ledger. They send events, core posts the journals, and the plan has
core announce each journal with `core.journal.posted`, so a product can link the journal to its
document. ADR 0030 left this open until there was a relay to carry events: core-worker has relayed
core's outbox since ADR 0072, but nothing in core writes to it yet.

Every journal core posts is stored through one function, `storeJournal`, inside the unit of work
of the use case that makes it: a product's event, an exception tried again, a journal entered by
hand, a reversal, a revaluation, opening balances, a contact's opening balance and an account's
balance moved to its sub-account.

This is a money path (⚑): the failure-path tests merge before the code.

## Decision

**1. Every journal is announced, once.** Whatever made it. The event carries where the journal
came from, so a product picks out its own and ignores the rest.

**2. The event: `core.journal.posted`, version 1,** defined in `@hk/contracts/events` with core's
catalog `coreEvents`. Its payload is the journal's id, number, type, posting and document dates,
period, currency, source (product, document type, document id, event id) and `reversalOf`. It has
no lines and no amounts: linking a document needs none, and a product that needs them reads the
journal from core. Adding them later is a version 2.

**3. Announced in the same transaction as the journal.** A new ledger port, `LedgerEvents`, with
one method, `journalPosted(journal)`, is called by `storeJournal` right after the journal is
stored. On the server it appends the event to core's outbox in the open transaction. So:

- a journal that is rolled back, for whatever reason after it was written, is not announced;
- a journal posted again (an event delivered twice, a request sent twice) is not stored again,
  so it is not announced again;
- an event that becomes a posting exception announces nothing until a retry posts it.

**4. The port is optional,** as the ledger's audit port is, so the ledger's existing money-path
tests need no edit. The server always gives it: Postgres tests of core's routes check the outbox
after a journal by hand, a reversal, opening balances, a contact's opening balance and a balance
moved to a new sub-account, so a server built without it, in any of the services, fails them.

**5. Not in this decision:**

- **Events for branches, warehouses and the chart** (ADRs 0025, 0028). No service consumes them
  yet. They are shaped with the first product that needs them, not guessed now.
- **An event when posting fails.** A product shows a document as waiting for posting until
  `core.journal.posted` arrives. An exception event is added when sales needs one.

**6. Built in two PRs.** The first holds this ADR, the event's definition, the port's type, the
in-memory store's version of it and the failure-path tests, marked `it.failing`. The second gives
the port to the ledger's services and the server, and turns each `it.failing` into `it`, changing
nothing else in those tests.

## Consequences

- The in-memory ledger store keeps what is announced with its books, so a failed unit of work
  takes its announcements with it, as a transaction does on PostgreSQL.
- One test makes PostgreSQL refuse the journal's audit record with a trigger, so the rollback is
  that of a real transaction, after the journal and its event were written.
- Published events are kept 30 days and unpublished ones until they are published (ADR 0078).
- ADR 0030's open item `core.journal.posted` is settled here; ADR 0030 is not changed.
