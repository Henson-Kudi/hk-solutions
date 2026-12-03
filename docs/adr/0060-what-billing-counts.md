# ADR 0060: What billing counts

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** Henson
- **Relates to:** ADR 0045 (entitlements), ADR 0049 (price books and starting a subscription),
  ADR 0050 (charges and payments), ADR 0057 (how the services of core answer one another), plan
  row 3.10b

## Context

A plan includes so many users, branches and warehouses, and each one more is charged, never
refused (ADR 0045). Billing asks how many a business uses through a port, `UsageReader`, and until
now only a stand-in answered it. Nothing said what counts as a user or a branch, and that decides
what a business pays.

Billing also reads HK's settings through `BillingPolicyReader`: the grace, which is entitlements'
policy, and three of its own.

## Decision

### What is counted is what can be used now (decided by Henson)

- **A user is an active member of the business, its owner included.** A suspended member cannot
  sign in, so is not counted. Neither is a removed member, nor an invitation nobody has accepted.
- **A branch or a warehouse is counted while it is open**, the main branch included. An archived
  one is not.
- **Lowering a count before a renewal lowers that renewal.** Raising it again afterwards is
  charged for the days left, as any extra added after a charge is issued (ADR 0050).

### Each service counts its own, and billing adds them up

- **Identity counts users** (`createMemberCounts`); **tenancy counts branches and warehouses**
  (`createLocationCounts`). Each product will count its own meters when it is built.
- **Billing puts the counts together** (`createUsageReader`). A meter two services both count is
  added up.
- **When one count cannot be read, there is no count at all.** A charge is never worked out from
  part of what a business uses.
- **A count is read when it is needed**, in a unit of work of the counting service. It is not
  stored: there is nothing to keep in step.

### HK's settings

- **The grace is read from entitlements' policy each time** (`createBillingPolicy`), so a change
  by HK's staff is seen at once.
- **The notice before a price moves, the lead before a renewal and how long a charge can be
  paid are HK's configuration**, given where the server is put together. A value that is not a
  whole number of days, zero or more, stops the server starting.

## Consequences

- With these, every port billing has is answered by a real service. The journey from a trial to
  a paid period can now be tested with nothing standing in.
- Counting reads every member, branch and warehouse of the business each time. A business has
  few of each; a count kept by the database would be the answer if that changed.
- Billing's three settings are not in a table. Changing one is a change of configuration and a
  restart, until HK's own admin needs to change them.

## Alternatives considered

- **Count a seat until the member is removed.** Rejected by Henson: a business would pay for
  someone who cannot sign in.
- **Count an invitation as soon as it is sent.** Rejected by Henson: it charges for people who
  may never join.
- **Count every branch and warehouse ever created.** Rejected by Henson: a business would pay
  for places it no longer uses.
- **Store the counts and update them as things change.** Rejected: one more thing that can
  disagree with the truth, on the money path, to save a few small reads.
