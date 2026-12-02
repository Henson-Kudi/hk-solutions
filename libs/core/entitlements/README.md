# core/entitlements

What a business may use, and how much of it is included. ADR 0045 has the decisions.

| Lib                                 | Runs on    | Holds                                                              |
| ----------------------------------- | ---------- | ------------------------------------------------------------------ |
| `@hk/core/entitlements/domain`      | anywhere   | Claims, standings, the gate, usage against what is included        |
| `@hk/core/entitlements/application` | anywhere   | `createEntitlements`, ports, in-memory store, conformance          |
| `@hk/core/entitlements/infra-pg`    | the server | The claims and policy tables, `PgClaimRepository`, `PgPolicyStore` |

## Checking access

```ts
await entitlements.assertAccess({ scope, product: 'payroll', mode: 'write' });
// rejects with PRODUCT_NOT_ENABLED or PRODUCT_READ_ONLY (HTTP 402)

const { extra } = await entitlements.usage({ scope, meter: 'users', used: 7 });
// never refuses: `extra` is how many are past what is included, to be charged
```

- **Access checks read claims and nothing else.**
- **A product is fully usable while TRIAL, ACTIVE or OVERDUE** (the grace). It is then READ_ONLY for
  90 days, then ARCHIVED. Nothing is deleted.
- **Standing is computed when asked, from the server's clock.**

## Writing claims

Only three callers write:

- **billing:** `setSubscription`, with the paid period of each product;
- **onboarding and billing:** `startTrial`, once per product, per business;
- **HK's staff:** `grant` and `revokeGrant`, with a reason and an end date, and `setPolicy` for the
  grace days.
