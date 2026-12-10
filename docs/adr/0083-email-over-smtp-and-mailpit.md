# ADR 0083: Email over SMTP, and Mailpit locally

- **Status:** Accepted
- **Date:** 2026-12-11
- **Decided by:** Henson (ADR 0079 point 6). The details below were proposed with this change and
  reviewed in its PR.
- **Relates to:** ADR 0019 (comms), ADR 0076 (providers behind our ports), ADR 0079 (point 6),
  ADR 0080 (signing up over HTTP), plan row 3.11

## Context

Signing up needs a code sent to the person (ADR 0016). Until now core had no sender at all, so
the local stack and the end-to-end test could not sign anyone up over HTTP: they made the person
with core's own code instead. ADR 0079 asked for a local mail catcher and an SMTP adapter, so that
both can sign up by email. Which SMS, WhatsApp and email providers HK uses in staging and
production is still a decision of its own (ADR 0076).

SMTP is not HTTP. Speaking it by hand means a connection that changes state with each command,
STARTTLS upgrades, dot-stuffing, MIME encoding of headers and bodies, and line lengths. Each is
easy to get subtly wrong, and some mistakes send mail that is malformed or unencrypted.

## Decision

**1. `@hk/core/comms/infra-smtp`** holds `createSmtpEmailSender({ url, from, requireTls?,
timeoutMs? })`, an `EmailSender` that passes the comms conformance suite. It takes an `smtp://` or
`smtps://` URL, with any user name and password in it, and nothing else.

**2. It uses nodemailer,** under ADR 0076's exception: SMTP is hard and risky to get right by
hand. The dependency rule `vendor-sdk-only-in-adapter` confines nodemailer to this lib.
nodemailer has no dependencies of its own.

**3. Encryption is required by default.** Over `smtp://` the sender insists on STARTTLS and
refuses to send if the server does not offer it. Only a local catcher sets
`SMTP_REQUIRE_TLS=false`. `smtps://` is encrypted from the start.

**4. What a failure means:**

| What happened                                                     | Error                  | Retry?          |
| ----------------------------------------------------------------- | ---------------------- | --------------- |
| The server refused for good (5xx), refused our sign-in, or no TLS | `PROVIDER_REJECTED`    | Never           |
| The server said "try later" (4xx), or the connection was refused  | `PROVIDER_UNAVAILABLE` | Later           |
| Anything else, a timeout above all                                | `DELIVERY_UNKNOWN`     | Never as failed |

nodemailer names every phase of a timed-out send the same way, so a timeout cannot tell whether
the message left. It is reported unknown, never failed (the rule for provider calls). The library's
own error is dropped: its message can hold the address.

**5. Core sends email when `SMTP_URL` is set,** with `EMAIL_FROM` (required with it) and
`SMTP_REQUIRE_TLS` (default true). Without `SMTP_URL` core sends no email, as before.

**6. Mailpit** runs in Compose beside the other local services, on 127.0.0.1 only: SMTP on 11025,
its page and API on 18025. It keeps every message and delivers none, so a local stack can send to
any address. The stack's core sends to it. Tests reach it through `acquireMailpit` in
`@hk/platform/testing`: the one named by `HK_TEST_SMTP_URL` and `HK_TEST_MAILPIT_URL`, or a
container of its own when `HK_TEST_CONTAINERS=1`, as CI sets. The image is pinned by digest.

**7. The end-to-end test signs a person up by email** through the gateway, reads the code from the
e2e stack's Mailpit, verifies it, and signs in.

## Consequences

- The local stack can sign people up by email. SMS still has no sender.
- When HK picks an email provider, it can use this sender if the provider takes SMTP, or get an
  HTTP adapter of its own if not. Either passes the same conformance suite.
- While adding the dependency rule, it turned out that the cruise's `exclude` hid every package
  that ships its code from a `dist/` folder, nodemailer among them: the pattern meant for our own
  build output matched inside `node_modules` too. It now matches our own build output only, and
  the boundary self-test plants a nodemailer import outside its lib to keep it so.
