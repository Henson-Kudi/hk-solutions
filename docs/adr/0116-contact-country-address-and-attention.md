# ADR 0116: A contact's country, address and attention line

- **Status:** Accepted
- **Date:** 2026-12-18
- **Decided by:** Henson, 2026-12-18: points 3 and 4. Points 5 to 7 are choices made while
  building it, for review in the PR
- **Relates to:** ADR 0114 (the fields, the address format, and keeping the old columns), ADR 0033
  (contacts, and each field keeping the edit made last)

## Context

ADR 0114 gave a contact a country, a structured address and an attention line, and left them to
its third PR. Two questions were new. A contact abroad has its own country: whose country is a
phone number typed without its code? And the address is checked against the contact's country:
what happens when only the country changes? A contact is edited offline, field by field, the
last edit winning (ADR 0033), so the answers also had to hold for an edit that arrives late.

## Decision

1. **Three new fields:** `country` (any ISO 3166-1 code; the business's when a new contact names
   none), `address` (by part, ADR 0114) and `attention` (one line of text, up to 200 characters).
   The `city` field goes: the city is a part of the address. Each is a field of its own for
   "the last edit wins".
2. **The address is checked against the contact's country:** its pack's format, or the generic
   one for a country without a pack. A refusal is the address's own (`ADDRESS_*`), naming the
   part, never its value.
3. **A phone number typed without its code is the contact's country's** (Henson). A Nigerian
   supplier's "0803 …" is read as +234. For a contact in the business's country nothing changes,
   and numbers already stored are untouched.
4. **Changing only the country is refused when the stored address does not fit the new one**
   (Henson): `CONTACTS_FIELD_INVALID`, field `address`, reason `not_in_country_format`, and the
   part. The screen asks for the address again, in the new format, in the same edit. Sending
   `address: null` moves the contact without one.
5. **An edit that arrives late is never refused for this.**
   - When the address was changed after the edit was made, the person editing never saw it, and
     the move goes through.
   - When the country was changed after the edit was made, the edit's address was written for a
     country no longer known here. It is read in the generic format, which takes any part.
   - Either way, a stored address may sit in a shape its country does not use. Printing shows
     the parts the country's format shows.
6. **Storage keeps what was there** (ADR 0114): `address` is the first street line and `city`
   the city. The other parts, the country and the attention line are new columns. Migration 0013
   fills each contact's country with its business's, and drops or renames nothing.
7. **A contact saved before 0013 is read as if saved now.**
   - Its address takes the later of the times its old `address` and `city` were changed.
   - Its country and attention line take the time it was made: the earliest time it holds.
   - The stored times are rewritten in the new shape at its next change. Nothing is rewritten
     by the migration.

## Consequences

- A contact's API `address` is a set of parts, and `city` is gone from it. Nothing calls the API
  yet (ADR 0114).
- Looking for duplicates takes a country too, so that local numbers typed for a contact abroad
  are read in its country.
- An edit now loads the contact before it reads the changes, since the contact's country decides
  how they are read. Asking to edit a contact that does not exist is refused as not found, before
  its changes are checked.
