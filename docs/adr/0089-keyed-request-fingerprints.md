# ADR 0089: Keyed request fingerprints

- **Status:** Accepted
- **Date:** 2026-12-11
- **Decided by:** Henson (2026-12-11, "keyed fingerprints" over leaving secret fields out of the
  fingerprint or splitting the password change in two calls)
- **Relates to:** ADR 0005 (idempotency), ADR 0066 (idempotency for a handler that opens its own
  transactions), ADR 0086 (step-up), ADR 0088 (the password as a step-up action). Supersedes the
  line of ADR 0005 that makes "the same request" a plain SHA-256, and the words of ADR 0086 that
  describe the step-up fingerprint as that SHA-256.

## Context

Two things keep a fingerprint of a request: the idempotency layer, to tell a retry from another
request under the same key (ADR 0005), and step-up, to bind a token to exactly one request (ADR
0086). Both took a plain SHA-256 over the operation and the request in canonical JSON, and kept it:
in `idempotency_keys` for a day, in `step_up_starts` until the proof, and in the step-up token,
which anyone holding it can read.

ADR 0088 makes `PUT /me/password` a step-up action whose body is the new password, and a step-up
route must be `@Idempotent`. The fingerprint of that request is then a fast, unsalted hash of the
password, and the request is short and well known. Anyone with a copy of the database or of a
backup could guess passwords against it at billions of tries a second, which undoes the slow hash
in `users`. The till PIN would follow the same path.

Three ways out were weighed:

1. **Key the fingerprint** with a secret the servers hold. A copy of the tables tells nothing
   without the key. It covers every route, now and later.
2. Leave secret fields out of the fingerprint, action by action. Every new secret route must
   remember it, and the token no longer binds the exact password confirmed.
3. Split the action in two calls: a step-up with an empty body that grants a short ticket, then an
   exempt call that sets the password. Nothing secret is fingerprinted, but it is a second pattern
   beside ADR 0086's.

Henson chose the first.

## Decision

- **The fingerprint is HMAC-SHA-256** under a key of at least 32 bytes, over the same canonical
  JSON as before: `{"operation": "PUT /me/password", "request": {"body": …, "params": …,
"query": …}}`, object keys sorted, a missing request read as `null`.
  `createRequestFingerprint(key)` in `@hk/platform/idempotency` makes it; the plain `hashRequest`
  is gone, so nothing can take an unkeyed fingerprint by mistake.
- **One function per service.** `createIdempotency` and the step-up checking of
  `@hk/platform/internal-auth` require it, and core's start of a step-up takes the same one. A key
  under 32 bytes is refused at start, and the error never shows it.
- **The key is `REQUEST_FINGERPRINT_KEY`**, base64. Every copy of a service needs the same one.
  Because core takes a step-up's fingerprint and the service that runs the action checks it, core
  and every service with step-up actions share it. Locally, `pnpm stack:up` writes it once into
  `deploy/compose/.env.local` as `HK_REQUEST_FINGERPRINT_KEY`, beside the other keys.
- **Changing the key** needs no list of old keys. A completed idempotency key lives a day and a
  step-up token two minutes, so a change only refuses, with 422 `IDEMPOTENCY_KEY_REUSED`, the
  retries of requests made in the day before, and asks for a new step-up for those in flight. It
  never runs a handler twice: a test proves it.

## Consequences

- One more secret per service with idempotency or step-up: `REQUEST_FINGERPRINT_KEY`. Henson sets
  it in the secret store at deployment, the same value for core and every service with step-up
  actions.
- No migration. `request_hash` stays text of 64 hex characters; rows written before the change
  hold the old SHA-256 and expire within a day. There is no production data yet.
- The tests of the three idempotency suites and the two of `@Idempotent()` each give the service a
  made-up key: one setup line in each, no assertion changed.
- `PUT /me/password` can now become a step-up action (ADR 0088's second PR) without keeping a fast
  hash of the password anywhere.
