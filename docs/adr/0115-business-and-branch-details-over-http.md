# ADR 0115: Business and branch details over HTTP

- **Status:** Accepted
- **Date:** 2026-12-18
- **Decided by:** Henson approved part 2 of ADR 0114 as proposed on 2026-12-18 (fields, routes,
  permission, no step-up). Points 2 to 5 are choices made while building it, for review in the PR
- **Relates to:** ADR 0114 (the fields and the address format), ADR 0025 (tenancy and its
  settings), ADR 0099 and ADR 0100 (the business and branch routes)

## Context

ADR 0114 put a business's and a branch's details in tenancy's settings and left the routes to its
second PR. Three things needed deciding on the way: how a setting whose checks depend on the
country gets its definition, how the UAE's emirate in the legal details starts the one in the
address, and what an opening period is.

## Decision

1. **One setting, `core.details`**, with five fields: `address`, `phone`, `email`, `website`,
   `hours`. Nothing is set by default. A branch may set its own address, phone and hours; email
   and website are the business's only (`businessOnly`). Resolution is the settings' own, field
   by field: the branch's, else the business's, else nothing. So the business's hours are the
   default hours of every branch.
2. **A setting's definition may be made from the business.** The settings use cases take a
   definition, or a function from the business to one, called inside the business's unit of work
   once the person is let in. The details' definition uses the country's address format and reads
   a phone typed without its code as a number of the business's country.
3. **The address prefill is a suggestion in the answer, not a stored value.** A country's address
   format may name, per part, a registration field it starts from (`prefill`; the UAE's region
   from the emirate). When no address applies, viewing the details answers `addressPrefill` with
   those parts; nothing is stored until someone saves an address. The pack's checks require the
   field to be a plain select field (no ID number) whose every option the part also lists, so a
   suggestion is always an address the format accepts.
4. **Opening hours** are a week of periods, Monday first, each `opens`/`closes` as `HH:MM` in the
   business's time zone, `24:00` for midnight, at most four a day, in order and not overlapping. A
   day left out is a day closed. A period does not run past midnight: a bar open until 02:00 on
   Friday is open 00:00 to 02:00 on Saturday as well.
5. **Phone, email and website are checked and kept in one form.** The phone is E.164, via the
   shared `parseLocalPhoneNumber` in comms (moved there from contacts, which now uses it too).
   The email is checked as comms checks one. A website without a scheme is taken as https; its
   scheme and host are kept in lower case.
6. **Errors name the field or the part, never the value.** A refused address keeps the country
   packs' `ADDRESS_*` codes with the part; anything else is `TENANCY_DETAILS_INVALID` with the
   field and the reason.
7. **Routes**: `GET` and `PATCH /business/details`, and `GET` and `PATCH
/branches/:branchId/details`. Every member may read them (a branch only if they work in it):
   they are what the business prints for its customers. Changing them needs `business:update`,
   the permission of the business's other settings, and no step-up: they are neither money nor
   security. Writes carry an idempotency key and answer the details as they now apply. A
   branch's request has no email or website field at all. The audit trail records which fields
   changed, never their values.
8. **Viewing runs offline** (`core.tenancy.view_details`): a till prints its branch's address
   and phone with no connection. A scripted story runs on in-memory and PostgreSQL storage and
   must give the same answers on both.
9. **`/countries` gains each country's address format**, with its lines, labels, options,
   prefixes and prefill, so a screen draws the form the server checks.

## Consequences

- The seller block of a document (ADR 0114 PR 4) can read the details of the branch it is issued
  from and get the business's wherever the branch set nothing.
- Branch managers who should keep their own branch's details need `business:update`, which also
  lets them change the business's. A narrower permission can come with the roles work if Henson
  asks for one.
- Overnight periods are two periods on two days. A business that wants "open 24 hours" sets
  `00:00` to `24:00`.
