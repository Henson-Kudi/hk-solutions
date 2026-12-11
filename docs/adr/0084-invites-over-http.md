# ADR 0084: Invites over HTTP

- **Status:** Accepted
- **Date:** 2026-12-11
- **Decided by:** Henson
- **Relates to:** ADR 0021 (invites), ADR 0066 (idempotency for use cases with their own
  transactions), ADR 0079 (three kinds of request), ADR 0080 (`/auth`), ADR 0081 (`/me`),
  ADR 0082 (a person's businesses), ADR 0083 (email), plan row 3.11

## Context

ADR 0021 built invites in identity: a member invites a phone number or an email with a role, the
person gets a link holding a random token, opens it, and accepts once signed in with that phone
number or email. Nothing reached them over HTTP, and core did not put them together.

Three different callers use invites, so they cannot share one kind of route (ADR 0079):

- a member of the business, signed in and admitted to it, invites and manages invites;
- anyone holding the link, not signed in, asks what it offers;
- the person, signed in, in no business yet, accepts it.

The link must lead somewhere, but no web or mobile app exists yet.

## Decision

Henson decided on 2026-12-11, after invites were chosen to come before the PIN and passkeys.

**1. Routes split by caller,** each under a prefix of its kind:

| Route                      | Kind     | What                                               | Answer                        |
| -------------------------- | -------- | -------------------------------------------------- | ----------------------------- |
| `POST /invites`            | business | Invite someone (`members:invite`)                  | 201 the invite, where it went |
| `GET /invites`             | business | The invites waiting, newest first (`members:view`) | 200                           |
| `POST /invites/:id/resend` | business | Send it again, with a new link                     | 200                           |
| `DELETE /invites/:id`      | business | Cancel it                                          | 204                           |
| `POST /auth/invite`        | public   | What a link offers, before signing in              | 200                           |
| `POST /me/invites/accept`  | account  | Take it up                                         | 200 the membership            |

`/invites` is core's first `business` prefix. The gateway admits the member to the business as
for any product route, with `product: 'core'`, and forwards a user token. Core checks the
permission from the token, and the use case checks it again from the member's role as it stands.

**2. The business's writes take an Idempotency-Key** (`@Idempotent({ transactions: 'own' })`,
ADR 0066). Each sends a message, and a retry must get the first answer without sending a second.
Run twice, none sends a second message: inviting again is refused (`IDENTITY_INVITE_EXISTS`),
resending again is too soon, and cancelling again changes nothing. The preview reads only; accepting is refused once done.
Both are exempt, as the other `/auth` and `/me` writes are.

**3. The token travels after `#` in the link, and in request bodies only.** A browser never sends
the part after `#` to a server, so the token stays out of web servers' logs and `Referer`
headers. The page reads it and POSTs it. The preview is a POST for the same reason.

**4. `INVITE_LINK_BASE` is a required setting with no default,** such as
`https://app.example.com/invite`, without `#` or `?`. A link that goes nowhere would otherwise be
sent to real people. The local stack sets a placeholder, and its end-to-end test reads the token
from the email in Mailpit.

**5. "Wait, then try again" is 429.** Resending too soon (`IDENTITY_INVITE_RESEND_TOO_SOON`)
joins the wait refusals of ADR 0080, with `Retry-After`. The limits waiting does not lift (sent
too often, too many waiting) stay 409.

**6. Accepting answers the membership,** not the business. The business then shows in
`/me/businesses` once it is open (ADR 0082), where a client finds it to enter.

**7. Tenancy answers identity's `BusinessNames`** with `createBusinessNames`, which reads the
name inside the business's own context. The preview has no member to act as, so it cannot use
`openBusiness`.

## Consequences

- An owner can bring staff in over HTTP, end to end through the gateway.
- Every deployment must set `INVITE_LINK_BASE` before core starts. Until there is an app, the
  link opens nothing useful.
- Still open, from ADR 0021: "invites waiting for me" for a person who signed up without the
  link, a limit on members by plan, how long settled invites are kept, and declining.
