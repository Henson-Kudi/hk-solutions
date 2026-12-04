# ADR 0069: The gateway, and which URL goes where

- **Status:** Accepted
- **Date:** 2026-12-04
- **Decided by:** Henson
- **Relates to:** ADR 0001 (architecture), ADR 0009 (contracts and manifests), ADR 0063 (how a
  server app is built), ADR 0065 (the frame of a server), ADR 0067 and 0068 (what the gateway
  asks core), plan sections 13.1 and 15, plan row 3.11

## Context

The gateway is what the outside world reaches. For each request it has to know which service
the URL belongs to, ask core whether the request may go through, and forward it. This ADR fixes
the first of those, and the frame of the gateway's server. Letting a request through, and rate
limits, come in the PRs after it.

Two things were Henson's to decide, on 2026-12-04: what a public URL looks like, and what the
gateway knows of a product that has shipped nothing yet.

## Decision

### A public URL is `/v1`, a prefix a service owns, and the rest

```
/v1/sales/invoices/42   ->   the sales service, asked for /sales/invoices/42
```

- **`/v1` is in front of every public URL.** Phones and desktops in the field keep calling an
  address for years. If a route ever has to change in a way an old app cannot handle, `/v2` can
  live beside `/v1` until the old apps are gone.
- **The version is the gateway's.** A service is asked for the path without it, and never knows
  which version it was reached by.
- **The prefix is what the product's manifest declares** (`publicRoutes`, ADR 0009). The longest
  prefix wins, by whole segments: `/sales` does not own `/salesforce`.

### A product is known by its key until it ships a manifest

No product exists yet, so there is no manifest to build the table from. Until a product ships
one, the gateway knows it by its key: `/v1/sales/…`, `/v1/payroll/…`. A key with an underscore is
written with a dash, as a prefix must be (`/v1/multi-business/…`).

**Why:** a business without the product is then told so from the first day (402, once requests
are let through), and not that the address does not exist.

### Core's own routes are listed in the contract

`contracts/core-api` lists the prefixes of core's public routes. They go to core, for any business
whatever its products. The list is empty until core has its first public route.

### A path that could be read two ways has no route

A segment that climbs (`..`) or stands still (`.`), an empty segment (`//`), a backslash, or a
percent-encoded slash, backslash or dot: no route, so a 404. The gateway decides who may reach a
service from the path. If the service behind it read the same path differently, that decision
would be about another address.

### The frame of the server

- Built and put in an image as ADR 0063 says, with the checks of ADR 0065: Nest injects by token,
  and a test lists every controller it serves.
- **It may import contracts and platform libs only**, never core or a product (the lint rules
  already say so). A test of the built app fails if code of either is inside it.
- **Ready means core is ready.** The gateway can let nobody through without asking core, so its
  `/health/ready` asks core's. It is therefore also not ready while core waits for its
  migrations.
- **It has no guard for internal tokens.** It is what the outside reaches; people come to it with
  their own session.
- Where each service is comes from one setting, `HK_SERVICE_URLS`. Core must be in it. A URL with
  a user or a password in it is refused.

## Consequences

- **`/health` and `/metrics` are on the same port as `/v1`.** The load balancer in front of the
  gateway must forward `/v1` and nothing else. This is a rule for every deployment.
- **Nothing is forwarded yet:** every address but health and metrics answers 404. The table is
  made and tested, and used from the next PR.
- How a product's manifest reaches the gateway is settled with the product generator (plan row
  5.1). The table already takes manifests.
- A product reached before its service is deployed will be asked for, and answered that the
  service is not there, once requests are let through. That is for the next PR to define.
- The gateway's list of packages is longer than what it loads, as ADR 0063 allows: it lists the
  database driver, which it never opens.

## Alternatives considered

- **No version in the URL.** Rejected by Henson: a breaking change would then need a scheme
  invented at the moment it is needed.
- **`/api/v1`.** Rejected: only useful if the API shared a hostname with the web app.
- **Know only the products that are deployed.** Rejected: a business would get "no such address"
  for a product it could buy.
- **Let each service see the version.** Rejected: every service would have to route on it.
- **Normalise an odd path and carry on.** Rejected: two programs normalising differently is
  exactly the risk.
- **A separate port for health and metrics.** Rejected for now: two listeners in every service
  for what a rule at the load balancer does.
