# gateway

What the outside world reaches (ADR 0069). For each request it will find the service the URL
belongs to, ask core whether the request may go through, and forward it.

**So far it is the frame and the table of routes.** Nothing is forwarded yet: every address but
health and metrics answers 404. Letting a request through, and rate limits, come next (plan row
3.11).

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
HK_SERVICE_URLS='{"core":"http://127.0.0.1:3000"}' PORT=3100 pnpm nx run gateway:serve
```

## Configuration

| Variable                        | What                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------- |
| `HK_SERVICE_URLS`               | JSON: where each service is, by its name. Core must be in it. No user or password in a URL. |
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

They need no database. `src/testing/fake-core.ts` stands in for core. `nx test` builds the app
first, and `built-app.integration.spec.ts` runs the built server as a process.
