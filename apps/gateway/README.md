# gateway

What the outside world reaches (ADR 0069, 0070, 0071 and 0079). For each request it finds the
service the URL belongs to, lets it in as its route says, and sends it on with a token of its own.

**Not yet:** core's own public routes (the contract lists none yet), provider webhooks, CORS and
WebSockets. See ADR 0070 and 0079.

## Three kinds of route (ADR 0079)

Each route says what it needs of whoever calls it. Every route of a product is `business`; each
of core's own prefixes says its kind in `@hk/contracts/core-api` (`CORE_PUBLIC_ROUTES`).

| Kind       | The client sends               | The gateway                                  | The service gets                                     |
| ---------- | ------------------------------ | -------------------------------------------- | ---------------------------------------------------- |
| `public`   | nothing                        | counts the address against a stricter limit  | the gateway's own token, scope `core.public:forward` |
| `account`  | a session token                | asks core whose session it is                | a person token: who, which session, when signed in   |
| `business` | a session token and a business | asks core whether the request may go through | a user token: who, where, what they may do           |

A session token, business or branch the client sends where it is not needed is dropped.

## What happens to a request that needs a business

| #   | Question                                                   | If not                             |
| --- | ---------------------------------------------------------- | ---------------------------------- |
| 1   | Does a service own the address?                            | 404                                |
| 2   | Does it carry a session token? (`Authorization: Bearer …`) | 401                                |
| 3   | Does it say which business it is in? (`X-Business-Id`)     | 400                                |
| 4   | Does core let it through?                                  | core's own answer: 401 403 404 402 |
| 5   | Is that service deployed here?                             | 503                                |
| 6   | A token is minted and the request is sent on               | 502, 504                           |

`X-Branch-Id` names the branch, when the request is in one. A route that needs only a session asks
2, then core whose session it is (its 401 passed on), then 5 and 6. A public route asks 1, the
stricter limit, then 5 and 6.

- **Core is asked for every request.** Nothing is kept, so signing out or losing a role works at
  the next request.
- **The service gets the gateway's token, not the client's**: who, which business and branch, and
  what they may do, as core answered. It is good for 60 seconds and for that one service.
- **The body goes on as it came.** The gateway reads none, but for a web client's refresh token
  (ADR 0131): with `X-HK-Refresh: cookie`, core's sign-in and refresh answers have the token moved
  into an httpOnly cookie, a refresh sends core the cookie's token, and sign-out clears it.
- **The gateway never sends a request twice.** After a 502 or 504 the client repeats it with the
  same idempotency key.

## How often anyone may ask

| Limit               | Counted for                                | Default      |
| ------------------- | ------------------------------------------ | ------------ |
| per address         | every request under `/v1`                  | 600 a minute |
| per address, public | every request to a `public` route, as well | 20 a minute  |
| per person          | every request core lets in                 | 300 a minute |

Over a limit: **429**, code `RATE_LIMITED`, with `Retry-After`.

- The counts are in Redis, shared by every gateway. **When Redis is away the gateway counts in
  its own memory** and requests keep going through. It says so once in the log.
- **`TRUSTED_PROXY_HOPS` must be right.** It is how many proxies of ours are in front: `0` when
  the gateway is reached directly, `1` behind one load balancer. Too low, and everybody is
  counted as one address. Too high, and anybody can choose the address they are counted under.
- A service is told the address the gateway found, in `X-Forwarded-For`.

`src/forward/forward.controller.ts` is the order above. `src/forward/forwarder.ts` lists the
headers a service is not given; most are every gateway's, in `@hk/platform/edge` (ADR 0121).

## Which URL goes where

```
/v1/sales/invoices/42   ->   the sales service, asked for /sales/invoices/42
```

- Every public URL starts with `/v1`. A service never sees the version.
- The prefix after it is what the product's manifest declares (`publicRoutes`). Until a product
  ships a manifest it is known by its key: `/v1/sales`, `/v1/payroll`, `/v1/multi-business`.
- Core's own public prefixes, each with its kind, are listed in `@hk/contracts/core-api`
  (`CORE_PUBLIC_ROUTES`).
- The longest prefix wins, by whole segments.
- A path that could be read two ways (`..`, `//`, a backslash, an encoded slash or dot) has no
  route.

`src/app/route-table.ts` is which routes there are; matching a path is `@hk/platform/edge`'s.

## Running it

```sh
HK_SERVICE_URLS='{"core":"http://127.0.0.1:3000"}' \
INTERNAL_AUTH_SIGNING_KEY='<the gateway\'s private key, as a JWK>' \
REDIS_URL=redis://127.0.0.1:63790 TRUSTED_PROXY_HOPS=0 PORT=3100 pnpm nx run gateway:serve
```

Core must hold the public half of that key, under `gateway`, in its
`INTERNAL_AUTH_TRUSTED_KEYS`. So must every service the gateway sends requests to.

## Configuration

| Variable                               | What                                                                                        |
| -------------------------------------- | ------------------------------------------------------------------------------------------- |
| `HK_SERVICE_URLS`                      | JSON: where each service is, by its name. Core must be in it. No user or password in a URL. |
| `INTERNAL_AUTH_SIGNING_KEY`            | **A secret.** The gateway's private key: a P-256 JWK with a `kid`, as JSON.                 |
| `REDIS_URL`                            | Where rate limits are counted. The gateway starts and serves without it being reachable.    |
| `TRUSTED_PROXY_HOPS`                   | **No default.** How many proxies of ours are in front of the gateway. See above.            |
| `RATE_LIMIT_ADDRESS_PER_MINUTE`        | Requests a minute from one address. `600` by default.                                       |
| `RATE_LIMIT_PERSON_PER_MINUTE`         | Requests a minute for one signed-in person. `300` by default.                               |
| `RATE_LIMIT_PUBLIC_ADDRESS_PER_MINUTE` | Requests a minute from one address to the routes that need no session. `20` by default.     |
| `ADMISSION_TIMEOUT`                    | How long core may take to say whether a request may go through. `3s` by default.            |
| `UPSTREAM_TIMEOUT`                     | How long a service may stay silent before the client is told 504. `30s` by default.         |
| `CORE_HEALTH_TIMEOUT`                  | How long core may take to say it is ready. `1500ms` by default.                             |
| `PORT`, `LOG_LEVEL`, `NODE_ENV`        | As every service (`@hk/platform/config`).                                                   |

## Ready and alive

- `GET /health/live`: 200 while the process works.
- `GET /health/ready`: 200 when **core is ready**. The gateway can let nobody through without
  asking core.

**In front of the gateway, forward `/v1` and nothing else.** `/health` and `/metrics` are on the
same port and are not for the outside.

## What it may import

Contracts and platform libs; what every gateway does is in `@hk/platform/edge`. Never core,
never a product: the lint rules refuse, and a test of
the built app fails if code of either is inside it.

## Tests

```sh
pnpm nx test gateway
```

They need no database. `src/testing/fake-core.ts` stands in for core and
`src/testing/fake-service.ts` for a service. `nx test` builds the app first, and
`built-app.integration.spec.ts` runs the built server as a process.
