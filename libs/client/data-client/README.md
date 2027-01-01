# @hk/client/data-client

How the clients talk to the services (ADR 0136). Plain TypeScript: no React, so the web, desktop
and mobile can all use it.

```ts
const transport = createTransport({ baseUrl: '' }); // the page's own origin, on the web
const auth = new SessionStore({ port: httpAuthPort(transport) }); // @hk/client/auth
const client = createApiClient({ transport, session: auth });
const core = httpCore(client);

await core.myBusinesses();
await core.access({ businessId }); // what the person may do there (ADR 0135)
```

- **`createTransport`** sends JSON to the gateway under `/v1`. A refusal throws an **`ApiProblem`**
  carrying the problem body (the forms lib puts it in words with `problemOf`); no answer, or one
  later than 30 seconds, throws **`ApiUnreachable`**; an answer its contract does not describe throws
  **`ApiAnswerInvalid`**, naming the fields and never their values. Nothing is logged.
- **`createApiClient`** calls as the signed-in person: the access token from the session, an
  `Idempotency-Key` on every write, `X-Business-Id` and `X-Branch-Id` for a request in a business,
  and `Step-Up-Token` when given one. After a 401 it asks the session for a newer token and sends
  the request once more with the same key, so a write is still done once. After an `ApiUnreachable`
  a write's outcome is unknown: send it again with the same `idempotencyKey`.
- **Ports, one per product.** `CorePort` has what the web shell needs: the person's businesses, their
  access in one, its entitlements and branches. `httpCore` answers it over the gateway; `FakeCore`
  answers it in memory for the screens' tests and stories.
- **`recordingFetch`** and **`json`** are for tests: a fetch that answers from a list and keeps what
  it was asked.

Run the tests with `nx test client-data-client`.
