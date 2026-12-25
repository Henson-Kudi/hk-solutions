# ADR 0123: Idempotency keys belong to their caller outside a business

- **Status:** Accepted
- **Date:** 2026-12-26
- **Decided by:** Henson, 2026-12-26 (fix the scope before the staff routes of billing and
  entitlements, in its own PRs). The points marked _proposed_ are defaults put forward here, for
  Henson to confirm or change at review.
- **Relates to:** ADR 0079 (routes of a person in no business), ADR 0089 (keyed request
  fingerprints), ADR 0121 and ADR 0122 (HK's staff), plan row 1.4 (idempotency, a money path)

## Context

`@hk/platform/idempotency` keeps one row per key and scope. The scope is the tenant and business
when a tenant context is active, and `public` otherwise. A business's member always has a tenant
context. A person on their own account (`/me`, ADR 0079) and a member of HK's staff (ADR 0121) do
not, so all of their keys share `public`.

Two such callers who send the same key, operation and request would therefore share one answer:
the second would be told the first one's result, and their own handler would never run. A
different request with the same key is refused as a reused key. Keys are random, so a collision is
unlikely, but nothing stops it, and the staff routes of billing and entitlements (a grant, a price
move) need keys that are safe.

## Decision

- **Outside a business, a key's scope is its caller** _(proposed)_: `person:<userId>` for a person
  token, `staff:<staffId>` for a staff token. A request with neither, before sign-in, stays
  `public`.
- **Inside a business nothing changes**: the tenant and business decide, so every member of a
  business shares its keys, and a retry from another device is answered the same.
- **The internal-auth middleware sets the caller** from the token, as it sets the tenant context,
  in a context of `@hk/platform/idempotency` (`runWithIdempotencyCaller`). No handler passes it
  on, and the interceptor is unchanged.
- **A service has no caller** _(proposed)_. Internal calls use keys that name what they are for
  (`${product}:${aggregate}:${id}:${step}`), and services are trusted.
- **No migration**: the scope is text.
- **Failure-path tests first** (a money path): PR 1 adds them, each that needs the code marked
  `it.failing`; PR 2 builds the context and the scope, and the marks come off.

## Consequences

- A key a person or staff member sent before the deploy is not found after it, under its new
  scope: a retry that crosses the deploy runs its handler again, as a retry with a new key would.
  Only a request still being retried at the moment of the deploy is affected.
- The staff routes of billing and entitlements (ADR 0120, PR 3b) can then take an
  Idempotency-Key.
