# core/billing

What a business pays. ⚑ Money path: tests are written and merged before the code. ADR 0046 has the
pricing decisions, ADR 0047 the subscription ones and ADR 0048 the charge ones.

| Lib                            | Runs on    | Holds                                                                                                                                                                     |
| ------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@hk/core/billing/domain`      | anywhere   | Price books, `priceQuote`, `prorate`, subscriptions                                                                                                                       |
| `@hk/core/billing/application` | the server | `createBilling`: price books, quotes, starting a subscription; `createCharging`: charges and payments; `createChanges`: changing a subscription; ports, in-memory storage |
| `@hk/core/billing/infra-pg`    | the server | the tables, and (next PR) the repositories on PostgreSQL                                                                                                                  |

## A quote

```ts
const quote = priceQuote(book, { products: ['sales', 'inventory'], cycle: 'yearly' }, { users: 7 });
// quote.value.lines, .monthly, .total, .included, .extras
```

- **One pure function for every surface**: the marketing site, onboarding, settings and HK's admin
  show the same number.
- **Every amount is a decimal string in the currency's minor units.** No JS number holds money.
- **Extras are charged, never refused**, by the meter's tiers.
- **Something added mid-period pays only for the days left**: `prorate`, rounded down.

## A subscription

```ts
const plan = planRenewal({ subscription, trialEndsAt, paidAt, held, current, usage, policy, timeZone });
// plan.value.timing.kind: 'renewal' | 'restart'; .quote; .subscription (its new period)
```

- **Pure functions**: they say what a payment or a change gives and costs. They store nothing.
- **A period is the same day each month, in the business's own time zone.**
- **Paid within the grace, it renews** from the old period's end, at the price book it is on.
  **Paid after, it restarts** from the payment, at the current price book.
- **Additions mid-period pay for the whole days left.** Removals, cycle switches and cancelling
  take effect when the period ends, with no refund.

ADR 0047 has the decisions.

## A charge

```ts
const { charge, creditLeft } = issueCharge({ id, kind: 'renewal', currency, amount, credit, collection, issuedAt, expiresAt });
const settlement = settleCharge({ charge, payment: { amount, currency, receivedAt } });
// settlement.value.outcome: 'paid' | 'credited' (with a reason and the credit)
```

- **Issued first, paid as issued.** A charge uses the business's credit first.
- **A payment settles a charge only when** the charge is open, the money was received before it
  expired, and it is exactly what is due. **Anything else becomes credit, whole**: there are no part
  payments, and nothing is paid twice.
- **Money is never made and never lost**: a property test checks it on generated charges and
  payments.

ADR 0048 has the decisions.

## The use cases

```ts
const billing = createBilling({ priceBooks, subscriptions, profiles, usage, trials, unitOfWork, clock, newId, audit });

await billing.publishPriceBook({ staff, book }); // HK's staff: versions in order, never edited
const quote = await billing.quote({ scope, actor, products, cycle }); // from the book the business is on
const { stored, trialled } = await billing.startSubscription({ scope, actor, products, cycle });
```

- **Nothing here works offline.** A price, a selection and a subscription are decided on the server.
- **`billing:manage` is the owner's alone by default.** `billing:view` is the manager's and the
  accountant's too.

ADR 0049 has the decisions.

## Charges and payments

```ts
const charging = createCharging({ ...storage, claims, profiles, usage, policy, clock, newId, audit });

const { charge, terms } = await charging.issuePeriodCharge({ scope }); // or the one already open
const done = await charging.confirmPayment({ scope, chargeId, paymentId, amount, currency, receivedAt });
// done.record.outcome: 'paid' (period and entitlements written) or 'credited' (with the reason)
await charging.sweepCharges({ scope }); // expires an open charge whose time has passed
const account = await charging.getAccount({ scope, actor }); // subscription, open charge, credit
```

- **A charge carries its terms.** A payment applies them and works nothing out again.
- **A payment is counted once**, by its id from core/payments.
- **Money and access are one unit of work**: the charge, the period, the entitlement claims and the
  payment's record are all written, or none is.
- **Credit is a list of lines**, each with its reason. The balance is their sum.

ADR 0050 has the decisions.

## Changing a subscription

```ts
const changes = createChanges({ ...storage, claims, usage, trials, policy, charging, clock, newId, audit });

const { addition } = await changes.addProducts({ scope, actor, products }); // a charge to pay, or null
await changes.removeProducts({ scope, actor, products }); // from the next period
await changes.switchCycle({ scope, actor, cycle }); // from the next period
await changes.cancelSubscription({ scope, actor }); // and resumeSubscription
await changes.movePrices({ staff, scope, priceBookId, from }); // HK's staff, with notice
```

- **A product added during a paid period is given when its charge is paid**, for the days left.
- **Using more is charged at the next renewal**, never during the period.
- **The open charge for a period is replaced** when what it is for changes: cancelled, its credit
  given back, and issued again.
- **Cancelling cancels the open charges.** A payment that arrives afterwards becomes credit.

ADR 0051 has the decisions.

## On PostgreSQL (the tables; the repositories follow)

```ts
export const billing = billingTables(core); // five tables
const storage = {
  priceBooks: new PgPriceBookStore(billing),
  subscriptions: new PgSubscriptionRepository(billing),
  charges: new PgChargeRepository(billing),
  credit: new PgCreditLedger(billing),
  payments: new PgPaymentLog(billing, newId),
  unitOfWork: createPgBillingUnitOfWork(database),
};
```

- **The database refuses what must never happen**: a second subscription, a second open charge,
  the same payment twice, a payment for another business's charge.
- **Of two requests at the same moment, one is refused** and changed nothing; it can be sent again.
- **Price books are the one table outside row-level security**: they are HK's, not a business's.

ADR 0052 has the decisions. Until the implementation PR, every repository method rejects with
`BILLING_NOT_IMPLEMENTED`.

## Still to come

The repositories on PostgreSQL. Then collecting the money through core/payments (plan row 7.1).
