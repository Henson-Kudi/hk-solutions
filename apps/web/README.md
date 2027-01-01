# apps/web

The web app (ADR 0137): sign in, choose a business, work in a branch. Built on the client libs:
`@hk/client/auth` (the session and its screens), `@hk/client/data-client` (the gateway),
`@hk/client/design-system`. React Router 8 and TanStack Query.

## Run it

```sh
pnpm stack:up        # the gateway and core in Docker, on 127.0.0.1:3300
nx serve web         # http://localhost:4200
```

The dev server sends `/v1` to the gateway, so the page and the API are one origin and the refresh
cookie works. `HK_GATEWAY_URL=http://127.0.0.1:3301 nx serve web` points it at another gateway.
Use `localhost`, not `127.0.0.1`: browsers keep the Secure cookie there over plain HTTP.

## Addresses

| Address                   | Page                                         |
| ------------------------- | -------------------------------------------- |
| `/sign-in`, `/sign-up`    | The auth screens; signed out only            |
| `/reset-password`         | A new password with a code                   |
| `/`                       | The business last opened, or the only one    |
| `/businesses`             | Choose a business                            |
| `/b/:businessId`          | The business's home                          |
| `/b/:businessId/:section` | A menu section: its product's screens, later |

## Tests

`nx test web` runs the whole app on fakes (FakeAuth behind the real session store, FakeCore, a
memory router): signing in, choosing and switching a business and a branch, the menu by role and
plan, signing out. `src/testing.tsx` has the helpers.
