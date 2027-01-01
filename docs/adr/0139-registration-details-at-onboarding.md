# ADR 0139: Registration details at onboarding: what may wait, and a warning for a number reused

- **Status:** Accepted
- **Date:** 2027-01-01
- **Decided by:** Henson, 2027-01-01, for row 4.3: the NIU is asked for later, before the first
  invoice, as the onboarding design has it; row 4.3's server work comes before its screens. The
  warning, the staff report and the owner's change follow what Henson agreed on 2026-12-02.
- **Decides:** which registration fields a business may start without, how a client learns what is
  still missing, and how a person is warned that a number is already on another of their own
  businesses.
- **Relates to:** ADR 0010 (the pack kernel), ADR 0011 (Cameroon), ADR 0012 (the UAE), ADR 0098
  (setting a business up over HTTP), ADR 0099 (a business over HTTP), ADR 0128 (HK's VAT on its
  charges), plan row 4.3.

## Context

The onboarding design's first step asks for the business's name, country, legal form, fiscal year
and currency, and lets the person start in about two minutes. Its Home then lists "Add your NIU and
RCCM" and "Choose your VAT regime" as tasks for later. The packs did not allow that: Cameroon's NIU
and tax regime were required to start, as was the UAE's VAT status.

On 2026-12-02 Henson agreed that registration numbers are never unique across merchants: a unique
rule lets one merchant lock the real owner out, and a "number already used" error tells anyone
which companies use HK. Onboarding was to guard against mistakes instead, with a format check, a
warning when an owner reuses a number of one of their own businesses (often a second shop that
should be a branch), a staff-only report of numbers in several accounts, and an owner-only,
audited change once the business has invoiced.

## Decision

**A required field says when it is required.** A pack field gains `requiredFrom`: `start` (the
default) or `first_invoice`.

- A business may start without a field required from its first invoice. A value given is still
  checked, as before.
- Cameroon: the NIU and the tax regime are required from the first invoice. RCCM stays optional.
- The UAE: the VAT status is required from the first invoice. The emirate and where the business is
  established (mainland or a free zone) stay required to start: they decide its address and its
  documents from the beginning.
- `GET /countries` gives each field's `requiredFrom`, so the first step asks only what it must.

**A business says what it still lacks.** `GET /business` gains `registrationMissing`: the keys of
the required fields not filled in yet, of either kind. It names fields, never values, and is the
same for every member, including one not shown the numbers themselves. Home turns it into a task.
Invoicing, when the Sales product lands, refuses to issue a business's first invoice while any key
is listed: that check belongs to Sales and comes with it.

**A number reused is a warning, never a refusal.** `POST /me/registration-check` takes a country
and registration numbers, and answers which of them another business the person owns, in that
country, already has: `{ shared: [{ field, businessId, businessName }] }`.

- A person token: it is asked before the first business exists, and when a business adds or
  changes its numbers. `businessId` names the business being changed, which is left out.
- Only the person's own businesses, as owner, are compared. A business they work in belongs to
  someone else, and a business of anyone else is never read. So the answer tells a person nothing
  they could not see themselves.
- Only ID numbers are compared: the pack's sensitive text fields (NIU, RCCM, TRN). A choice such
  as the tax regime is not.
- The numbers are compared in the form they are saved in, after the pack's own check. A number the
  country refuses is refused, with the same 422 as saving it. No number is ever sent back.
- It is a POST so the numbers never sit in an address, and it stores nothing: it needs no
  idempotency key.

**What waits.**

- _The staff-only report_ of numbers used in several accounts reads across every tenant. It gets
  its own PR, after this one.
- _The owner-only change once the business has invoiced_ needs invoices, which do not exist yet.
  Until Sales lands, `PATCH /business/legal-details` stays as ADR 0099 has it: `business:update`
  and a step-up. Making it owner-only now would be stricter than agreed, before there is anything
  on paper to protect. Sales adds the rule, and old invoices keep the number they were issued with.

## Consequences

- A person can start a business in Cameroon with its name and legal form alone, and in the UAE with
  its emirate and establishment too. What the business lacks is always visible in
  `registrationMissing`, not only at the moment of the first invoice.
- Until Sales exists nothing enforces the first-invoice fields, so a business can stay without them.
  That is harmless: nothing is printed or filed without Sales and Tax, and both come with the check.
- A client may warn twice, at the step and from Home: both are the same question, cheap to ask.
- HK's own VAT on its charges to a business (ADR 0128) already treats a business with no tax number
  as one without: it is unchanged.
