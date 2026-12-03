# core/tenancy

Who subscribes, the businesses they run, and the places those work in. Decisions and their
reasons: `docs/adr/0024` (accounts and businesses), `docs/adr/0025` (branches and warehouses)
and `docs/adr/0026` (settings).

```
Account (the "tenant")   the subscriber: a person or a group
  └─ Business            one legal entity: a country, a currency, one chart, one fiscal year
       └─ Branch         a location; every business has a main one
            └─ Warehouse where stock is kept (the register only)
```

Tenancy was delivered in three parts (plan row 3.3): **accounts and businesses**, **branches
and warehouses**, and **settings** with branch overrides.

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

Branches and warehouses are a second service over the same storage:

```ts
const locations = createLocations({
  businesses: new PgBusinessRepository(tables),
  branches: new PgBranchRepository(tables),
  warehouses: new PgWarehouseRepository(tables),
  unitOfWork,
  audit,
  clock,
  newId,
});

// For a request that names a branch, after openBusiness:
const actor = { userId, isOwner: who.isOwner, permissions: who.permissions, branchIds: who.branchIds };
const branch = await locations.openBranch({ scope, actor, branchId });
```

Use cases: `listBranches`, `openBranch`, `createBranch`, `updateBranch`, `archiveBranch`,
`restoreBranch`, `listWarehouses`, `createWarehouse`, `updateWarehouse`, `archiveWarehouse`,
`restoreWarehouse`. None runs offline.

Identity's invites need a business's name. Give them tenancy's:

```ts
createInvites({ ..., businesses: { nameOf: (scope) => businesses.businessName(scope) } });
```

Settings are a third service. Tenancy stores and resolves them; the product that owns a
setting declares it:

```ts
const settings = createSettings({ businesses, branches, settings: new PgSettingsRepository(tables, newId), unitOfWork, audit });

// In the product that owns the setting:
const preorders: SettingDefinition<PreorderSettings> = {
  key: 'sales.preorders',
  defaults: { enabled: true, reservation: 'ON_FIRST_PAYMENT' /* ... */ },
  parse, // checks the fields being set; refuses any it does not know
  businessOnly: [], // fields a branch may not override
  permission: 'business:update',
};

const { values, sources } = await settings.readSetting({ scope, actor, definition: preorders, branchId });
await settings.changeBranchSetting({ scope, actor, definition: preorders, branchId, changes: { reservation: 'ON_CREATE' } });
```

A field is resolved default → business → branch, field by field. Giving a field `null` clears
it from that layer. Use cases: `readSetting` (runs offline), `changeBusinessSetting`,
`changeBranchSetting`.

## Rules worth knowing before changing anything

- **`businesses`, `branches`, `warehouses` and `settings` are tenant-scoped; `tenants` is the only global
  tenancy table.** A business's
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
- **The country and the currency never change. The time zone, the fiscal year and the accounting
  basis change only during set-up.**
- **A business counts its days in one time zone**, the country's default unless it picks another
  the country pack lists (ADR 0054). Billing's periods and the ledger's "today" come from it.
- **Tenancy trusts the `Actor` it is given.** It must come from identity's `authorize`, never
  from the request.
- **Every business has exactly one main branch, and it is never archived.** It is created with
  the business. Nothing is ever deleted: branches and warehouses are archived, and keep their
  names and codes.
- **A member limited to some branches is told "not found" for the others**, never "not
  allowed". Every use case that takes a branch or a warehouse goes through that check.
- **"One name, one code" is decided by the unique indexes.** The repository turns the index that
  refused into the right error. Do not replace that with a read before the write.
- **Tenancy knows no setting.** Do not add a setting's fields or rules here: they belong in a
  `SettingDefinition` in the product that owns it. The tests use a made-up one
  (`TEST_ORDERS_SETTING`).
- **A change to a setting takes the setting's lock first**, then reads, alters and writes the
  layer. Without it, two changes at once lose one's fields.
- **`readSetting` must behave the same on every storage.** A new adapter runs
  `runSettingsParityScenario` and compares with `SETTINGS_PARITY_TRANSCRIPT`.
- **The audit trail carries the names of the fields that changed, never their values.**
- A new adapter for a repository must pass its conformance suite:
  `tenantRepositoryConformance`, `businessRepositoryConformance`, `branchRepositoryConformance`,
  `warehouseRepositoryConformance`, `settingsRepositoryConformance`.

## Testing

`createInMemoryTenancyStore` gives repositories with a unit of work that rolls back on failure,
like a database, and the same wall between businesses. `createRecordingBusinessAccess` stands in
for identity. The `infra-pg` tests need PostgreSQL (`pnpm infra:up`) and run against the real
identity code.

## Review

`infra-pg/src/lib/schema.ts` becomes a migration. It needs Henson's line-by-line review.
