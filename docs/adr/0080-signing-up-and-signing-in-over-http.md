# ADR 0080: Signing up and signing in over HTTP

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decided by:** Henson
- **Relates to:** ADR 0016 (sign-up and codes), ADR 0017 (sessions and the password lockout),
  ADR 0067 (401 and 402 have no kind of their own), ADR 0069 (the gateway's route table),
  ADR 0079 (three kinds of request), plan row 3.11

## Context

ADR 0079 gave core's routes three kinds: `public`, `account` and `business`. The gateway decides
the kind by the start of the address: every prefix in `CORE_PUBLIC_ROUTES` is of one kind. So the
routes that need no session (signing up, signing in) and those that need one (signing out, "my
sessions") cannot share a prefix.

The use cases for the first kind are written: `accounts` (sign-up, codes, password reset) and
`sessions` (sign-in, refresh), in `core/identity/application`. Three of their refusals mean "wait,
then try again", and say how long in `retryAfterSeconds`:

- `IDENTITY_OTP_RESEND_TOO_SOON`: a new code asked for too soon after the last;
- `IDENTITY_OTP_RESEND_LIMIT`: too many codes asked for in a short time;
- `IDENTITY_ACCOUNT_LOCKED`: password sign-in locked after ten wrong passwords.

Their kinds gave them 409 and 403.

## Decision

Henson decided on 2026-12-10.

**1. Two prefixes: `/auth` with no session, `/me` with one.** A client calls them at `/v1/auth/...`
and `/v1/me/...`.

| Route                            | Use case                        | Answer                          |
| -------------------------------- | ------------------------------- | ------------------------------- |
| `POST /auth/sign-up`             | `accounts.signUp`               | 201, the user and the code sent |
| `POST /auth/verify-code`         | `accounts.verifyCode`           | 200                             |
| `POST /auth/resend-code`         | `accounts.resendCode`           | 200, where the code went        |
| `POST /auth/sign-in/password`    | `sessions.signInWithPassword`   | 200, the session's tokens       |
| `POST /auth/sign-in-code`        | `sessions.requestSignInCode`    | 200, where the code went        |
| `POST /auth/sign-in/code`        | `sessions.signInWithCode`       | 200, the session's tokens       |
| `POST /auth/refresh`             | `sessions.refresh`              | 200, the next tokens            |
| `POST /auth/password-reset-code` | `accounts.requestPasswordReset` | 200, where the code went        |
| `POST /auth/password-reset`      | `accounts.resetPassword`        | 204                             |

The `/me` routes (sessions, signing out, the password, "my businesses") come in their own PR.
The routes, their bodies and their answers are in `@hk/contracts/core-api`.

Rejected:

- **`/identity` with `/identity/me` inside it.** A prefix of one kind inside a prefix of another is
  easy to get wrong: the gateway takes the longest match, a reader may not.
- **Resource names** (`POST /sessions` to sign in, `POST /users` to sign up). Refreshing and signing
  out would need prefixes of their own, of different kinds.

**2. "Wait, then try again" is 429 with `Retry-After`.** The three refusals above answer 429 Too
Many Requests, with the same code and details as before, and a `Retry-After` header with the
seconds to wait, rounded up. Browsers, mobile HTTP libraries and retry tools understand it
without code of their own. The contract lists the three as `WAIT_REFUSALS`.

Rejected: keeping 409 and 403, with clients reading `retryAfterSeconds` from the body.

**3. Only the gateway, forwarding, reaches them.** Each `/auth` route requires the scope
`core.public:forward` (ADR 0079), which core lists for the gateway alone. A person's token, a user
token and every other service's token are refused.

**4. None takes an `Idempotency-Key`** (ADR 0079 point 4). Each route says why beside it:

- a code works once;
- a request for a code sends at most another one, and core limits how often;
- an answer with tokens is never stored, and a repeat starts another session or is refused.

**5. No answer says whether an identifier has an account.** This was already true of the use
cases, and the routes keep it: asking for a code for a number nobody holds gets the same answer
as for a real one, and sends nothing.

## Consequences

- **A refresh token used again within a few seconds is a retry, not a theft.** It is answered with
  another pair, as long as the pair it was exchanged for has not been used (ADR 0017's grace).
  Used again after that, the session ends.
- **Signing up on the local stack fails until it can send a code:** core has no message sender
  yet. Mailpit and an SMTP adapter come next but one (ADR 0079 point 7). The end-to-end test
  signs in through the gateway, with a person its own code made.
- **The gateway passes a 429 of core on as it is,** with its `Retry-After`. The gateway's own 429,
  `RATE_LIMITED`, is a different code.
