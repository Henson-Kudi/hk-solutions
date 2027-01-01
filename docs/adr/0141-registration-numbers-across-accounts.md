# ADR 0141: Registration numbers held in several accounts, for staff

- **Status:** Accepted
- **Date:** 2027-01-01
- **Decided by:** Henson, 2027-01-01, for row 4.3: a keyed index, a report of ids and names, a
  permission of its own, and a backfill command.
- **Decides:** how HK's staff find an ID number (NIU, RCCM, TRN) that businesses of more than one
  account hold, without weakening the wall between businesses.
- **Relates to:** ADR 0024 (tenancy and row-level security), ADR 0120 (staff accounts), ADR 0121
  (admin gateway), ADR 0139 (registration details at onboarding), plan row 4.3.

## Context

On 2026-12-02 Henson agreed that registration numbers are never unique across merchants (ADR 0139).
A unique rule lets one merchant lock the real owner out, and a "number already used" error tells
anyone which companies use HK. Instead, an owner is warned when they repeat a number of their own,
and HK's staff get a private report of numbers held in several accounts, for fraud review.

A business's registration lives in its own `businesses` row, behind row-level security. Core's
database role sees one business at a time, so the question "who else holds this number?" cannot be
asked behind the wall. There were three ways to answer it:

- a database role that bypasses row-level security, which would weaken isolation for every query
  run as it;
- entering every business in turn for each report, which grows slower with every business;
- an index written beside each business.

## Decision

**A global index of keyed fingerprints.** `registration_fingerprints`: one line per business and ID
field, holding the business and its account, the country, the field, and a hex HMAC-SHA256 of the
country, field and canonical number, under a key only core has.

- Never the number, never a name. Without the key a fingerprint says nothing, and a number cannot
  be tried against it.
- It is global, like `tenants` and the membership directory, and listed in `TENANCY_GLOBAL_TABLES`.
- It is written in the same transaction as the business it mirrors, when the business is created
  and whenever its registration changes, and only for that business. The two cannot disagree.
- The ID fields are the pack's sensitive text fields, the same ones the owner's warning compares.
  The same field of two countries is never compared.
- Migration `0021_add_registration_fingerprints` adds the table and its index. It touches no
  existing table.

**The key is `REGISTRATION_INDEX_KEY`**, at least 32 bytes, as base64, the same on every copy of
core. The local stack makes it once into `deploy/compose/.env.local` as
`HK_CORE_REGISTRATION_INDEX_KEY`, beside the other keys. Changing it makes every fingerprint stale
until the backfill runs again.

**The report** is `GET /staff/shared-registrations`, through the admin gateway.

- It gives each number held by businesses of two accounts or more: the country, the field, and for
  each business its account id, business id and trading name. Staff then open a business with the
  existing staff routes.
- A number repeated only within one account is left out: that is the owner's own warning.
- Each name is read inside its own business, behind its own wall. The index only says where to
  look.

**It needs `platform:registrations.review`**, a permission of its own, so only staff given fraud
review see it. The admin role holds every platform permission, so it holds this one.

**A backfill command fills the index** for businesses saved before it: `node index-registrations.js`,
run by an operator in core's container after the migrations, like `start-platform.js`.

- It never runs on start. It walks every business through the membership directory, a page at a
  time, and writes each one's lines inside its own tenant transaction. It needs no bypass.
- Running it again is safe: it replaces each business's lines.
- It writes counts only, never a number, name or id.

## Consequences

- HK's staff can see when two merchants claim the same NIU, RCCM or TRN, and nobody else can.
- One more secret for core. Every copy must have the same one.
- One more write when a business is created or its registration changes.
- The report reads every business it names, one transaction each. That is fine while the shared
  numbers are few; a page of results can come later if they are not.
- Official checks against the DGI and the FTA, and a "verified" mark, are still later work.
