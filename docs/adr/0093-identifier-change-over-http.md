# ADR 0093: Adding or changing a phone number or email over HTTP

- **Status:** Accepted
- **Date:** 2026-12-12
- **Decided by:** Henson (2026-12-12: change and add, the old value held seven days, cancel by link
  ending every session, two PRs; ADR 0092 is the first). The points marked _proposed_ are defaults
  put forward in this PR, for Henson to confirm or change at review.
- **Relates to:** ADR 0092 (the rules, the use cases and the table; this is its second part), ADR
  0091 (recovery over HTTP, whose cancel link, notices and alerts this follows), ADR 0086 and ADR
  0088 (step-up actions).

## Context

ADR 0092 built the rules of adding or changing a phone number or email, and left for a second part
the routes, the step-up action, the wording of the notices, their cancel link and the wiring in
core. Building them raised a few choices of their own.

## Decision

- **Routes.** Under `/me`: `POST /me/identifier/code` sends a code to the new phone number or
  email, and `PUT /me/identifier` adds or changes to it with that code (200, with the kind, whether
  it was added, and `settlesAt`). Under `/auth`, with no session,
  `POST /auth/identifier-change/cancel` takes the token of a notice's link (204). Sending a code
  and cancelling take no Idempotency-Key, each for the reason its route gives; the PUT does, as every
  step-up action does.
- **A step-up action, `core.identifier.change`.** The PUT needs a step-up for its exact body, the
  new value and its code, as setting the password does. The step-up's summary shows the new value
  masked, never the code.
- **The order a client follows:** ask for a code to the new value, then start the step-up with the
  body it will send (the new value and that code), prove it, then send the PUT. The code to the new
  value proves the person holds it; the step-up proves it is them.
- **A wait of a week is a 409, not a 429.** "One change a week" (`IDENTITY_IDENTIFIER_CHANGE_TOO_SOON`)
  and "too new to recover with" (`IDENTITY_RECOVERY_IDENTIFIER_NEW`) say until when in their
  details. A Retry-After of days is not a retry, as for a recovery still waiting (ADR 0091).
- **The cancel link** is `IDENTIFIER_CHANGE_LINK_BASE` followed by `#` and the token, like the
  recovery link. The setting is required, with no default, so a link that goes nowhere is never
  sent to real people. It is a setting of its own because its page says something else.
- **The notices** go to every verified phone number and email of the person but the new one:
  that is the old one for a change, and the other kind for an addition. A change or an addition
  carries the link and when it stops working; a cancel carries no link, and asks the person to sign
  in and change their password. The new value is shown masked; in an SMS its dots become stars,
  which the GSM alphabet has, so the message stays at its cheapest. A test checks every SMS.
- **Phones get an SMS, not WhatsApp** _(proposed)_, as for recovery: the notices have no approved
  WhatsApp template yet. A notice that does not go is a warn log line,
  `identifier change notice not delivered`, with the kind of identifier only.
- **Alerts** are the `security alert` warn line of ADR 0091, with the events
  `identifier_changed` and `identifier_change_cancelled` and ids only.

## Consequences

- One more required setting for core, `IDENTIFIER_CHANGE_LINK_BASE`, set at deployment beside
  `RECOVERY_LINK_BASE`; locally Compose sets it to `http://hk.localhost/identifier-change`.
- The web and mobile apps need a page at the link that sends its token to
  `/v1/auth/identifier-change/cancel`, and a screen for the change. Until then, the token is read
  from the message in Mailpit or the fake SMS sender.
- An email can only be added or changed where core can send email. Removing a phone number or
  email is still to come (ADR 0092).
