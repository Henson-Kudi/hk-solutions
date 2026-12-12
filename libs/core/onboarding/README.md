# core/onboarding

The saga that takes a person who has signed up to a business that is open and on trial (plan
section 8.1, ADR 0055).

| Lib                               | Runs on    | Holds                                                        |
| --------------------------------- | ---------- | ------------------------------------------------------------ |
| `@hk/core/onboarding/domain`      | anywhere   | `progressOf`, `firstFiscalYearStart`                         |
| `@hk/core/onboarding/application` | the server | `createOnboarding`: the three steps, and where a business is |

```ts
const onboarding = createOnboarding({ security, access, businesses, chart, ledger, billing, clock });

const { business } = await onboarding.startBusiness({ userId, country, name, legalForm });
await onboarding.setUpBooks({ scope, actor, chart: { from: 'template' } }); // chart, first fiscal year
await onboarding.chooseProducts({ scope, actor, products, cycle }); // subscription and trials
const progress = await onboarding.getProgress({ scope, actor }); // steps, next, complete
```

- **It does nothing itself.** It asks tenancy, the chart of accounts, the ledger and billing, and
  each keeps its own rules.
- **Each part of a step is done only when it is not there yet.** A step that failed half-way is
  finished by asking for it again; a step asked for twice does nothing the second time.
- **The first fiscal year is the one that holds today**, in the business's own time zone.
- **Only the owner sets a business up**, and only with a passkey or the authenticator app: the
  `security` step comes first, and `startBusiness` is refused without it (ADR 0094, ADR 0095).
- **No table.** Where a business is, is told from what the services hold.

## Still to come

Posting the opening balance sheet (ADR 0035).

## The whole journey

`core/onboarding/journey` runs it from sign-up to a business on trial, for Cameroon and the UAE,
through the real services and the real country packs on PostgreSQL (ADR 0057).
