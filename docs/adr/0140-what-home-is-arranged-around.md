# ADR 0140: What a person's Home is arranged around

- **Status:** Accepted
- **Date:** 2027-01-01
- **Decided by:** Henson, 2027-01-01, for row 4.3: the answer to onboarding's "Your role" step is
  kept in core, per person and business, not on the device.
- **Decides:** where the answer to "What's your role?" is kept, who may set it, and how an app reads
  it.
- **Relates to:** ADR 0024 (tenancy), ADR 0135 (what a person may do in a business), ADR 0139
  (registration details at onboarding), plan row 4.3.

## Context

The onboarding design's second step asks "What's your role at the business?" with four answers:
business owner, accountant or bookkeeper, manager, or something else. It says the answer arranges
Home and the first tasks, and that it "doesn't limit what you can do". The role a person holds is
what decides that.

A person can be in several businesses, and does different things in each: the owner of one shop,
the accountant of a friend's. They may open HK on a phone and on a laptop.

## Decision

**It is kept on the membership.** `memberships.home_focus`: `owner`, `accountant`, `manager` or
`other`, or null until the person says. A check constraint keeps it to those four.

- Per person and business, so it follows the person to every device, and differs from one business
  to the next.
- Migration `0020_add_home_focus` adds the column, nullable and with no default, and the check. It
  adds only: no existing row changes, and nothing is dropped or renamed.

**It grants nothing.** It is not a role and no permission reads it. The role alone decides what a
person may do.

**Each member sets their own.** `PUT /business/home-focus` with `{ focus }`, as any active member of
the business, for themselves alone: no permission is named, as with `GET /business/access`.

- Setting the same value again changes nothing, so the route needs no idempotency key.
- It is not audited. It changes how one person's Home looks, and nothing anyone else sees or can do.
- Anything else than the four is refused: 400 at the route, `IDENTITY_HOME_FOCUS_INVALID` in the
  use case.

**An app reads it with the person's access.** `GET /business/access` gains `homeFocus`, which the
web app already asks for each business. It is read from the membership as it stands, as the rest
of that answer is (ADR 0135).

The four keys are in the contracts (`HOME_FOCUSES`), for clients, and in identity's domain, for the
rule. A test at the route checks that the two lists are the same.

## Consequences

- Onboarding's second step saves the answer, and Home can be arranged from it on every device.
- Someone invited to a business has no answer until they give one. Home shows its plain layout
  until then: "something else" in the design.
- `GET /business/access` has one more field. A client built before this would not notice it; a
  client built after it needs a core that sends it, so core is deployed first, as usual.
