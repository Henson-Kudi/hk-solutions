# ADR 0133: Verifying a sign-up's last code signs the person in

- **Status:** Accepted
- **Date:** 2027-01-01
- **Decided by:** Henson, 2027-01-01: the last code verified starts a session, in a server change
  of its own before the sign-up screens.
- **Decides:** what `POST /auth/verify-code` answers once nothing is left to verify.
- **Relates to:** ADR 0016 (accounts and codes), ADR 0017 (sessions), ADR 0080 (signing up and in
  over HTTP), ADR 0088 (the second step), ADR 0094 (a session that must set up a strong factor),
  ADR 0131 (the web refresh cookie), ADR 0132 (the client's session), row 4.1 (`client/auth`).

## Context

A person signs up with their name and a phone number or email, and core sends a code to it. Until
now, verifying the code answered `{ userId, complete, codeSent }`: the account was active, but the
person was not signed in. To get a session they had to sign in, and with no password yet (the
design makes it optional, added after sign-up) that meant asking for a second code, a second SMS,
straight after the first.

The design goes from "Verify" to "Secure your account" (add a passkey or a password), which needs a
session. The options were:

1. **Verifying signs in.** The code just proved the person holds the phone number or email, which
   is exactly what a sign-in code proves.
2. **A second code to sign in.** No server change; a second message, paid for, and a step.
3. **A password at sign-up**, used to sign in after verifying. Unlike the design, and it makes a
   password the price of an account when codes alone are enough.

## Decision

**The last code verified starts a session,** as a sign-in code does.

- **The answer** has an `outcome`, as a sign-in's does:
  - `next_code`: another phone number or email is left to verify, and its code is sent. No session
    yet (an account with both verifies the phone, then the email).
  - `signed_in`, or `setup_required` when the session may only set up a strong factor (ADR 0094):
    the session's tokens, as a sign-in answers them.
  - `verified`: verified, with no session. The person signs in as usual. This is the answer for a
    person with an authenticator, whose sign-in has a second step (ADR 0088), and for an account
    that may not sign in.

  `complete` and `codeSent` stay, with the meaning they had.

- **The session starts in the unit of work that uses the code up,** as a sign-in's does, so a code
  can never be spent without its session, nor start two.
- **Never past a second step.** A person can verify an email after signing in with their phone and
  setting up the authenticator. Verifying that email then starts no session: they sign in with
  the authenticator.
- **The request takes an optional `deviceName`,** for the session it starts.
- **The web client's refresh token goes in the cookie** (ADR 0131): `verify-code` joins the routes
  that issue a refresh token, and the gateway moves it out of the answer. A `next_code` or
  `verified` answer has no token and goes on as it came.
- **Nothing else changes.** The route is still public, rate-limited and exempt from idempotency
  keys (a code works once). Sign-in is recorded in the audit trail as `login` with method `otp`, as
  a code sign-in is.

## Consequences

- One code at sign-up, then straight to "Secure your account".
- `Accounts` can start a session. It takes an optional `verifySignIn` (the token codec and the
  strong-factor check) and, without it, answers `verified`. Core's assembly always gives it. Tests
  built without it keep the old behaviour.
- The contract's `codeVerified` becomes a union on `outcome`, with `cookieCodeVerified` for the
  web. Clients that read only `complete` keep working.
- The verification code now proves as much as a sign-in code, and gives as much. Its limits
  (attempts, expiry, resends) are those of every code (ADR 0016).
