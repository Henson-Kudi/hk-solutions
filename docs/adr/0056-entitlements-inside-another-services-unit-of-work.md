# ADR 0056: Entitlements can be asked from inside another service's unit of work

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** Henson
- **Relates to:** ADR 0045 (entitlements), ADR 0049 (starting a subscription), ADR 0050 (charges
  and payments), ADR 0055 (onboarding), plan row 3.10

## Context

Three decisions already made have one service of core call entitlements from inside a unit of
work it has open for a business:

- **Billing starts the trials** in the unit of work that saves the subscription (ADR 0049), so
  that a failure leaves neither.
- **Billing writes the claims of a paid period** in the unit of work that marks the charge paid
  (ADR 0050): "money and access are written together".
- **Identity asks which products are enabled** while it authorises a person.

None of them works with the real entitlements service. Every use case of entitlements began by
reading HK's policy in a system unit of work, and a system unit of work cannot open inside a
tenant one: the database layer refuses it (`TRANSACTION_KIND_MISMATCH`), rightly, since the two
kinds of transaction see different rows.

Nothing had failed, because each service was tested against a stand-in for entitlements. ADR
0050 stated that entitlements writes its claims inside billing's unit of work without checking
that it could. Building the test of the whole onboarding journey (row 3.10), with the real
services on one database, is what found it.

## Decision

### The policy is read in the unit of work that is open

- **Entitlements reads HK's policy inside the business's unit of work**, the one its use case
  opens or the one a caller already has open, instead of in a system unit of work of its own
  first.
- **So every use case for a business can be called from inside another service's unit of work for
  that business.** What it writes commits, or is rolled back, with the caller's work.
- **The policy table belongs to no business and has no tenant policy on it** (ADR 0045), so a
  business's transaction can read it. Reading it there shows no other business anything.
- **Saving the policy stays a system act**, outside any business. Only reading changed.
- **A call for another business than the caller's is still refused**, by the tenant context
  (`TENANT_CONTEXT_SWITCH`).

### The database layer gives the open transaction of either kind

- **`requireOpenTransaction`**, beside `requireTenantTransaction` and `requireSystemTransaction`.
- **It is for tables that belong to no business.** A business's own table still goes through
  `requireTenantTransaction`, which refuses a system transaction.
- **Nesting rules do not change.** A system transaction still cannot open inside a tenant one, or
  the reverse.

## Consequences

- ADR 0049's and ADR 0050's atomicity now holds with the real service. The adapters from
  billing's ports (`TrialStarter`, `SubscriptionClaims`) and identity's (`ProductEntitlements`)
  to entitlements are written with the journey test and the server's wiring.
- A lesson for the remaining rows: a port that says "called inside X's unit of work" is a claim
  about the other service, and needs a test with the real service on PostgreSQL, not a stand-in.
  The onboarding journey test is the first; row 3.11 wires the rest.
- Entitlements' policy is read once per use case, inside the transaction, instead of once before
  it. It is one small row.

## Alternatives considered

- **Call entitlements before or after the caller's unit of work.** Rejected: a trial started
  with no subscription saved, or a payment counted with no access given, are the states ADR 0049
  and ADR 0050 exist to rule out.
- **Let a system transaction open inside a tenant one.** Rejected: it would be a second
  connection, not part of the caller's transaction, so nothing would commit together; and the
  rule protects every other table.
- **Pass the policy in from the caller.** Rejected: billing and identity would each have to know
  entitlements' policy and where it is kept.
- **Move the policy table under the tenant policy.** Rejected: it is HK's one setting for the
  whole platform and belongs to no business.
