# admin-gateway

What HK's own staff reach (ADR 0121). It is the merchant gateway's twin, built on the same
`@hk/platform/edge`, but it sends everything to core, under `/v1/staff`, and nowhere else.

**Not yet:** core's staff routes themselves (signing in, the people, the roles) come in PR 3 of
ADR 0120. Until then core answers 404 to everything the admin gateway lets through.

## Two kinds of route (ADR 0121)

Listed in `@hk/contracts/core-api` (`ADMIN_ROUTES`). The longest prefix wins, by whole segments.

| Kind           | Prefixes                     | The admin gateway                           | Core gets                                                        |
| -------------- | ---------------------------- | ------------------------------------------- | ---------------------------------------------------------------- |
| `staff-public` | `/staff/auth`, `/staff/join` | counts the address against a stricter limit | the admin gateway's own token, scope `core.staff-public:forward` |
| `staff`        | everything else in `/staff`  | asks core whose staff session the token is  | a staff token: who, which session, which platform permissions    |

- **It mints no `user` or `person` token**, and core takes no `staff` token from anyone else.
- **It drops `X-Business-Id` and `X-Branch-Id`.** A staff session never opens a business: a staff
  route names the business it is about in its path or its body.
- **Core is asked for every request** to a `staff` route, so a suspension works at once.
- Only `STAFF_TOKEN_INVALID` (401) of core's answers is passed on. Anything else that goes wrong
  in asking is a **503** `ADMIN_GATEWAY_CORE_UNAVAILABLE`: a 401 of core's that is about the
  admin gateway's own token must not sign every member of staff out.

## What happens to a request

| #   | Question                                                    | If not                    |
| --- | ----------------------------------------------------------- | ------------------------- |
| 1   | Is the address in `ADMIN_ALLOWED_NETWORKS`, when it is set? | 404, before anything else |
| 2   | Is the address within its limit?                            | 429                       |
| 3   | Is it a route of the admin gateway?                         | 404                       |
| 4   | `staff-public`: is the address within the stricter limit?   | 429                       |
| 4   | `staff`: does it carry a token, and is it a staff session?  | 401, or core's 401; 503   |
| 5   | `staff`: is the member of staff within their limit?         | 429                       |
| 6   | A token is minted and the request is sent on to core        | 502, 504                  |

`src/forward/forward.controller.ts` is this order. `/health` and `/metrics` are on the same port
and answer from anywhere: whatever is in front must forward `/v1` and nothing else.

## How often anyone may ask

| Limit                     | Counted for                                     | Default      |
| ------------------------- | ----------------------------------------------- | ------------ |
| per address               | every request under `/v1`                       | 120 a minute |
| per address, staff-public | every request to signing in or joining, as well | 10 a minute  |
| per member of staff       | every request to a `staff` route core lets in   | 300 a minute |

Counted in Redis under `hk:admin-gateway:limit`, apart from the merchant gateway's, and in memory
while Redis is away, as at the merchant gateway.

## Configuration

| Variable                               | Required | Default | What                                                                 |
| -------------------------------------- | -------- | ------- | -------------------------------------------------------------------- |
| `CORE_URL`                             | yes      |         | where core is: `http://core:3000`                                    |
| `INTERNAL_AUTH_SIGNING_KEY`            | yes      |         | its own private P-256 JWK, with a `kid`. A secret. Not the gateway's |
| `REDIS_URL`                            | yes      |         | where the limits are counted                                         |
| `TRUSTED_PROXY_HOPS`                   | yes      |         | proxies of ours in front: `0` reached directly, `1` behind one       |
| `ADMIN_ALLOWED_NETWORKS`               | no       | every   | networks requests are taken from: `203.0.113.0/24,2001:db8::/32`     |
| `RATE_LIMIT_ADDRESS_PER_MINUTE`        | no       | 120     |                                                                      |
| `RATE_LIMIT_PUBLIC_ADDRESS_PER_MINUTE` | no       | 10      |                                                                      |
| `RATE_LIMIT_STAFF_PER_MINUTE`          | no       | 300     |                                                                      |
| `CORE_HEALTH_TIMEOUT`                  | no       | 1.5s    | how long core may take to say it is ready                            |
| `ADMISSION_TIMEOUT`                    | no       | 3s      | how long core may take to say whose staff session a token is         |
| `UPSTREAM_TIMEOUT`                     | no       | 30s     | how long core may stay silent before the client is told 504          |
| `PORT`, `LOG_LEVEL`, `NODE_ENV`        | no       |         | as every service                                                     |

- **Core must trust its key**: its public half goes in core's `INTERNAL_AUTH_TRUSTED_KEYS`, under
  `admin-gateway`, beside the gateway's.
- **An entry of `ADMIN_ALLOWED_NETWORKS` that is not a network stops the start.** A mistake is
  never read as "everyone".
- It is not ready while core is not.

## Running it

```
pnpm stack:up                    # with the rest; the admin gateway is on 127.0.0.1:3400
nx test admin-gateway            # builds, then tests it in this process and as built
```
