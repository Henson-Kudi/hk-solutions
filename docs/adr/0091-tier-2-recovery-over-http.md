# ADR 0091: Tier 2 recovery over HTTP

- **Status:** Accepted
- **Date:** 2026-12-11
- **Decided by:** Henson (2026-12-11: cancel by a link in every notice and from a session, alerts
  as warn log lines, the second part of ADR 0090). The points marked _proposed_ are defaults put
  forward in this PR, for Henson to confirm or change at review.
- **Relates to:** ADR 0090 (tier 2 recovery, as built; this adds to its second part), ADR 0087
  (the recovery tiers), ADR 0080 (signing in over HTTP, and the refusals that mean "wait"), ADR
  0084 (the invite link, whose form the cancel link follows).

## Context

ADR 0090 built the rules, the use cases and the table of tier 2 recovery, and left for a second
part the routes, the wording of the notices, the cancel link, the alert log line and the sign-in
that cancels. Building them raised a few choices of their own.

## Decision

- **Routes.** Under `/auth`, with no session: `POST /auth/recovery/code` sends a code,
  `POST /auth/recovery` starts with it (201), `POST /auth/recovery/complete` completes with a
  fresh one and answers how many passkeys were removed, and `POST /auth/recovery/cancel` takes the
  token of a notice's link (204). Under `/me`: `GET /me/recovery` shows the open one or null, and
  `DELETE /me/recovery` cancels it. None takes an Idempotency-Key, each for the reason its route
  gives: a code works once, and cancelling again changes nothing.
- **"Wait a day" is a 429.** `IDENTITY_RECOVERY_BLOCKED` joins the refusals that mean "wait, then
  try again", with a Retry-After header. A recovery still waiting is a 409 with its `readyAt`: a
  wait of days is not a retry.
- **The cancel link** is `RECOVERY_LINK_BASE` followed by `#` and the token, as an invite's is:
  a browser never sends what follows `#` to a server. The setting is required, with no default, so
  a link that goes nowhere is never sent to real people.
- **Phones get an SMS, not WhatsApp** _(proposed)_. A WhatsApp message outside a conversation
  needs a template WhatsApp has approved; until the notices have theirs, SMS reaches every phone.
  Emails get an email. A notice that does not go is a warn log line,
  `recovery notice not delivered`, with the kind of identifier and never the phone number or
  email; the others still go.
- **Who owns an open business** _(proposed)_: anyone who owns an account in tenancy, with a
  business set up or still being set up. No business can be closed yet, and the longer wait is the
  safer one. When closing exists, a closed business stops counting.
- **The sign-in that cancels** is the second step of a sign-in (a code from the app or a backup
  code) and a passkey sign-in. Each calls `afterStrongSignIn` once its session has committed; a
  password or a code alone does not. A failure to cancel is a warn log line, never a failed
  sign-in.
- **Alerts** are one warn line, `security alert`, with `alert: "security"`, the event and ids
  only. An alarm on that field is set up at deployment.

## Consequences

- One more required setting for core, `RECOVERY_LINK_BASE`. Henson sets it at deployment, beside
  `INVITE_LINK_BASE`; locally Compose sets it to `http://hk.localhost/recovery`.
- At deployment, a CloudWatch metric filter on `alert = "security"` and an alarm on it, for HK's
  security team.
- The web and mobile apps need a page at the link that sends its token to
  `/v1/auth/recovery/cancel`, and screens for the three steps. Until then, the token is read from
  the message in Mailpit.
