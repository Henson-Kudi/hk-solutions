# ADR 0054: A business has a time zone

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** Henson
- **Relates to:** ADR 0010 (country packs), ADR 0024 (accounts and businesses), ADR 0047
  (subscription periods), ADR 0053 (fiscal years opened by postings), plan row 3.10

## Context

Two parts of the system count days where the business is, and neither could ask the business:

- **Billing** starts and ends subscription periods on the business's own day (ADR 0047, decided
  by Henson: "the business's local date"). Its use cases take the zone through a port.
- **The ledger** opens fiscal years up to the one after today's (ADR 0053), where today is the
  business's own date.

At 23:30 UTC on 31 December it is already 1 January in Douala and in Dubai. A server that used
its own date would put that evening's sales in the wrong year.

## Decision

- **A country pack lists the country's IANA time zones, the default first.** Cameroon:
  `Africa/Douala`. The UAE: `Asia/Dubai`. Each has one zone and no summer time.
- **A business has one time zone.** It is the country's default unless the business picks another
  that the pack lists. A zone the pack does not list is refused
  (`TENANCY_TIME_ZONE_INVALID`).
- **It may change during set-up and not after**, like the fiscal year start and the accounting
  basis: periods are built on it.
- **The pack's zones are validated** when a pack is checked: at least one, none twice, each a zone
  the runtime knows.
- **The database checks the shape only** (an area and a place). Which zones a country has is the
  pack's to say, and nothing in tenancy names a country.

## Consequences

- Where the services are wired (row 3.11), billing's business profile and the ledger's `today`
  both come from the business's time zone.
- A country with several zones (not one we serve today) lists them all, and onboarding asks.
- A business cannot move zones once it is active. If that is ever needed it is a use case of its
  own, with billing's and the ledger's agreement, as for the fiscal year start.

## Alternatives considered

- **Take the zone from the country alone, with no column.** Rejected: it works for our two
  countries and breaks for the first country with two zones.
- **Store a UTC offset.** Rejected: an offset is not a zone. It says nothing about summer time,
  and the date helpers take IANA names.
