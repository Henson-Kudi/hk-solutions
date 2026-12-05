# gateway

What the outside world reaches (ADR 0069, ADR 0070). For each request it finds the service the
URL belongs to, asks core whether the request may go through, and sends it on with a token of
its own.

**Not yet:** rate limits (next, plan row 3.11), routes that need no session or no business
(sign-in, webhooks, "my businesses"), CORS and WebSockets. See ADR 0070.

## What happens to a request

| #   | Question                                                   | If not                             |
| --- | ---------------------------------------------------------- | ---------------------------------- |
| 1   | Does a service own the address?                            | 404                                |
| 2   | Does it carry a session token? (`Authorization: Bearer …`) | 401                                |
| 3   | Does it say which business it is in? (`X-Business-Id`)     | 400                                |
| 4   | Does core let it through?                                  | core's own answer: 401 403 404 402 |
| 5   | Is that service deployed here?                             | 503                                |
| 6   | A token is minted and the request is sent on               | 502, 504                           |

`X-Branch-Id` names the branch, when the request is in one.

- **Core is asked for every request.** Nothing is kept, so signing out or losing a role works at
  the next request.
- **The service gets the gateway's token, not the client's**: who, which business and branch, and
  what they may do, as core answered. It is good for 60 seconds and for that one service.
- **The body goes on as it came.** The gateway reads none.
- **The gateway never sends a request twice.** After a 502 or 504 the client repeats it with the
  same idempotency key.

`src/forward/forward.controller.ts` is the order above. `src/forward/forwarder.ts` lists the
headers a service is not given.

## Which URL goes where

```
/v1/sales/invoices/42   ->   the sales service, asked for /sales/invoices/42
```

- Every public URL starts with `/v1`. A service never sees the version.
- The prefix after it is what the product's manifest declares (`publicRoutes`). Until a product
  ships a manifest it is known by its key: `/v1/sales`, `/v1/payroll`, `/v1/multi-business`.
- Core's own public prefixes are listed in `@hk/contracts/core-api` (`CORE_PUBLIC_PREFIXES`).
- The longest prefix wins, by whole segments.
- A path that could be read two ways (`..`, `//`, a backslash, an encoded slash or dot) has no
  route.

`src/app/route-table.ts` is all of it.

## Running it

```sh
HK_SERVICE_URLS='{"core":"http://127.0.0.1:3000"}' \
INTERNAL_AUTH_SIGNING_KEY='<the gateway\'s private key, as a JWK>' \
PORT=3100 pnpm nx run gateway:serve
```

Core must hold the public half of that key, under `gateway`, in its
`INTERNAL_AUTH_TRUSTED_KEYS`. So must every service the gateway sends requests to.

## Configuration

| Variable                        | What                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------- |
| `HK_SERVICE_URLS`               | JSON: where each service is, by its name. Core must be in it. No user or password in a URL. |
| `INTERNAL_AUTH_SIGNING_KEY`     | **A secret.** The gateway's private key: a P-256 JWK with a `kid`, as JSON.                 |
| `ADMISSION_TIMEOUT`             | How long core may take to say whether a request may go through. `3s` by default.            |
| `UPSTREAM_TIMEOUT`              | How long a service may stay silent before the client is told 504. `30s` by default.         |
| `CORE_HEALTH_TIMEOUT`           | How long core may take to say it is ready. `1500ms` by default.                             |
| `PORT`, `LOG_LEVEL`, `NODE_ENV` | As every service (`@hk/platform/config`).                                                   |

## Ready and alive

- `GET /health/live`: 200 while the process works.
- `GET /health/ready`: 200 when **core is ready**. The gateway can let nobody through without
  asking core.

**In front of the gateway, forward `/v1` and nothing else.** `/health` and `/metrics` are on the
same port and are not for the outside.

## What it may import

Contracts and platform libs. Never core, never a product: the lint rules refuse, and a test of
the built app fails if code of either is inside it.

## Tests

```sh
pnpm nx test gateway
```

They need no database. `src/testing/fake-core.ts` stands in for core and
`src/testing/fake-service.ts` for a service. `nx test` builds the app first, and
`built-app.integration.spec.ts` runs the built server as a process.
