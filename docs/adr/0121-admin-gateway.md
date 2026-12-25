# ADR 0121: The admin gateway

- **Status:** Accepted
- **Date:** 2026-12-25
- **Decided by:** Henson, 2026-12-24 (a separate admin gateway, ADR 0120) and 2026-12-25 (the
  gateways share one library; an optional list of allowed networks, built now). The points marked
  _proposed_ are defaults put forward here, for Henson to confirm or change at review.
- **Relates to:** ADR 0007 (internal tokens), ADR 0069, 0070, 0071 and 0079 (the gateway: routes,
  admission, rate limits, kinds of route), ADR 0120 (HK's staff accounts)

## Context

HK's staff sign in with their own accounts (ADR 0120), never as people of a business. Henson
decided that they reach core through a gateway of their own, so that the merchant gateway, which
the whole world calls, has no path to staff routes at all, and a fault or a leaked key of one
gateway gives nothing of the other.

The merchant gateway (`apps/gateway`) already does most of what such a gateway needs: it matches a
`/v1` URL to the service that owns it, refuses a path two programs could read differently, finds
the address a request came from, counts requests in Redis, and forwards a request with a token of
its own. An app cannot import another app.

## Decision

### One library for both gateways

- **The machinery moves to `@hk/platform/edge`** (decided by Henson), with no change in what the
  merchant gateway does: matching a path against prefixes, the ambiguous-path rule, the client's
  address and its IPv6 /64 key, named rate limits in Redis with the in-memory fallback (ADR 0071),
  the forwarder and the headers it drops, reading a bearer token, and the 502 and 504 answers,
  with the codes clients already know.
- **What a gateway decides stays in it**: which routes it has, what a route needs, how it asks
  core, and which limits it counts. The library imports platform libs only, never contracts.
- **The move is its own PR**, proven by the merchant gateway's tests passing unchanged.

### The admin gateway

- **`apps/admin-gateway`**, a service of its own, with its own private key, signing as
  `admin-gateway`. Core holds its public half under that name.
- **It forwards to core and nothing else**, under `/v1/staff/...` _(proposed)_. It has no product
  routes, and drops `X-Business-Id` and `X-Branch-Id`: a staff session never opens a business.
- **Two kinds of route** _(proposed)_:
  - `staff-public`: signing in, its second step, refreshing, joining. No session. Core gets the
    admin gateway's own service token, with a scope for these routes.
  - `staff`: everything else. The admin gateway asks core, for every request, whose staff
    session the access token is, so a suspension works at the next request. Core gets a staff
    token.
- **A staff token is a fourth kind of internal token** _(proposed)_, beside `user`, `person` and
  `service`: `token_use: staff`, the staff member, the session and the platform permissions, for
  60 seconds and for core only.
  - Only `admin-gateway` may mint one. It cannot mint a `user` or `person` token, and the
    merchant gateway cannot mint a `staff` one.
  - Core accepts a staff token only on a route marked `@RequireStaff()`, and a route so marked
    accepts nothing else.
- **Tighter limits than the merchant gateway's** _(proposed)_: 120 requests a minute from one
  address, 10 a minute from one address to the `staff-public` routes, 300 a minute for one staff
  member. Over a limit: 429 with `Retry-After`, as now.
- **`ADMIN_ALLOWED_NETWORKS`** (decided by Henson): an optional list of networks (CIDR). Empty,
  anyone may reach the sign-in. Set, a request from anywhere else is answered 404 before anything
  else is done, so the admin gateway says nothing of itself. The address is found as the merchant
  gateway finds it (`TRUSTED_PROXY_HOPS`).
- **In the local stack** on its own port, beside the merchant gateway.

### In what order

1. **2a**: `@hk/platform/edge`, the merchant gateway moved onto it, and this ADR.
2. **2b**: the staff token in `@hk/platform/internal-auth`, `@RequireStaff()`, and core's route
   that tells the admin gateway whose staff session a token is. `internal-auth` needs Henson's
   line-by-line review.
3. **2c**: `apps/admin-gateway`, the allowed networks, the local stack and its end-to-end test.

The staff routes themselves (signing in, the people, the roles) follow in PR 3 of ADR 0120.

## Consequences

- A fix to the path rules, the address or the limits is made once and holds at both gateways.
- The merchant gateway's code moves, so its next diff is larger than its change. Its tests do not
  move with it, so they still prove what it does.
- Staff traffic can be put behind its own load balancer, domain and network rules without touching
  the merchant side.
- One more service to deploy, with one more key to keep.
