# core/tenancy

Who subscribes, and the businesses they run. Decisions and their reasons: `docs/adr/0024`.

```
Account (the "tenant")   the subscriber: a person or a group
  └─ Business            one legal entity: a country, a currency, one chart, one fiscal year
       └─ Branch         a location (next part)
```

Tenancy is delivered in three parts (plan row 3.3). The first is here: **accounts and
businesses**. Branches and warehouses, then settings with branch overrides, follow.

| Lib           | Runs on              | What it holds                                                  |
| ------------- | -------------------- | -------------------------------------------------------------- |
| `domain`      | API, desktop, mobile | The business, its rules, validation against a country pack     |
| `application` | API, desktop, mobile | Ports, the use cases, in-memory adapters, conformance suites   |
| `infra-pg`    | API only             | The `tenants` and `businesses` tables, PostgreSQL repositories |

## Using it

```ts
const businesses = createBusinesses({
  tenants: new PgTenantRepository(tables),
  businesses: new PgBusinessRepository(tables),
  unitOfWork: createPgTenancyUnitOfWork(database),
  packs: createPackRegistry([cmPack, aePack]),
  access, // core/identity's createAccess(...): tenancy calls its provisionBusiness
  audit,
  clock,
  newId,
});

const { tenant, business } = await businesses.createBusiness({
  userId,
  country,
  name,
  legalForm,
  registration,
});
```

For each request, after identity has said who the person is in the business:

```ts
const who = await access.authorize({ userId, businessId, branchId });
const business = await businesses.openBusiness({
  scope: { tenantId: who.tenantId, businessId },
  actor: { userId, isOwner: who.isOwner, permissions: who.permissions },
});
```

Use cases: `createBusiness`, `openBusiness`, `updateBusiness`, `completeSetupStep`,
`businessName`. None runs offline.

Identity's invites need a business's name. Give them tenancy's:

```ts
createInvites({ ..., businesses: { nameOf: (scope) => businesses.businessName(scope) } });
```

## Rules worth knowing before changing anything

- **`businesses` is tenant-scoped; `tenants` is the only global tenancy table.** A business's
  row is its own (`id = business_id`), so a business sees one row. Do not add a way to list
  businesses across the wall: identity's `listBusinesses` is the list.
- **Nothing here checks a country.** Legal forms, currencies, the fiscal year and registration
  fields come from the country's pack. The tests use a made-up pack
  (`createTestBusinessPack`), so a real pack can change without changing them.
- **A business in `SETUP` is open to its owner only.** `openBusiness` is the gate, and every
  use case that works inside a business goes through the same check. A permission does not get
  a non-owner past it.
- **Creating a business is one unit of work**: the account, the business, identity's roles and
  owner, and the audit event. Do not move any of them out of it.
- **Registration values are ID numbers.** They never go in an error, a log or the audit trail.
  Errors carry the field's key and a reason; the audit trail carries which fields changed.
- **The country and the currency never change. The fiscal year and the accounting basis change
  only during set-up.**
- **Tenancy trusts the `Actor` it is given.** It must come from identity's `authorize`, never
  from the request.
- A new adapter for a repository must pass its conformance suite:
  `tenantRepositoryConformance`, `businessRepositoryConformance`.

## Testing

`createInMemoryTenancyStore` gives repositories with a unit of work that rolls back on failure,
like a database, and the same wall between businesses. `createRecordingBusinessAccess` stands in
for identity. The `infra-pg` tests need PostgreSQL (`pnpm infra:up`) and run against the real
identity code.

## Review

`infra-pg/src/lib/schema.ts` becomes a migration. It needs Henson's line-by-line review.
