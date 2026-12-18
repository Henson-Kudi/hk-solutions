# core/contacts

The people and organisations a business deals with: customers, suppliers, employees. One contact,
several roles. Plan row 3.8. Decisions and their reasons: `docs/adr/0033`.

Changes here need Henson's line-by-line review where they touch accounts or the ledger.

## What a contact is

The business's one record of who someone is and how to reach them:

| Field                | Notes                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `kind`               | `person` or `organisation`                                                                                                                 |
| `name`               | Required. Not unique: two people may share a name                                                                                          |
| `roles`              | `customer`, `supplier`, `employee`; at least one                                                                                           |
| `country`            | ISO 3166-1, any country. The business's unless set (ADR 0116)                                                                              |
| `phones`             | Up to 5, each with a label and whether WhatsApp may reach it. Typed with a country code or the local way, which is the contact's country's |
| `emails`             | Up to 5, in lower case                                                                                                                     |
| `address`            | By part, written the way the contact's country writes one; the generic way for a country without a pack (ADR 0114)                         |
| `attention`, `notes` | Free text. `attention` is the person a document is addressed to                                                                            |
| `taxIds`             | Registration numbers, by kind: a tax number, a trade register entry                                                                        |
| `kyc`                | An identity document, of a kind the country's pack lists. Needs `contacts:kyc` to see or change                                            |

What a role needs beyond that belongs to the module that uses it: what a customer owes to the
ledger, an employment to HR. Logging in is identity's, not a contact role.

## Auxiliary accounts

Each customer role and each supplier role has its own account, kept apart from the chart beneath
a collective account (411, 401). A contact who is both has two. See ADR 0033.

- Numbers are a prefix, a dash and a sequence: `4111-00042`. The prefix is the collective
  account's code unless the merchant sets another; a new prefix applies from the next account.
- The server gives numbers. A contact created offline waits for its number.
- Each account may sit under another collective account of the same kind (4112 for a group
  company). The ledger does not use this yet.

## Using it

```ts
const contacts = createContacts({
  contacts: new PgContactRepository(tables, newId),
  unitOfWork: createPgContactsUnitOfWork(database),
  profiles,
  chart,
  usage,
  gate,
  audit,
});
await contacts.createContact({ scope, actor, contactId, fields, occurredAt });
await contacts.updateContact({ scope, actor, contactId, changes, occurredAt });
```

Create, edit, read, list and the duplicate check work offline; on a device pass
`numbering: 'defer'`. When two devices edit one contact, each field keeps the edit made last on
its device's clock.

For tests: `createInMemoryContactsStore()` and the stand-ins beside it. A new storage must pass
`contactRepositoryConformance`, `contactRepositoryFailureConformance` and
`runContactsParityScenario`. A test that empties these tables does so in one `truncate`.

## Opening balances

`recordOpeningBalance` records what a customer owed the business, or the business a supplier,
before it used HK (ADR 0035). The books post it through the `ContactLedger` port, which
core/ledger provides as `createContactLedger`. It is one OPENING journal: the contact's collective
account, naming the contact, against the equity account the business chooses (capital, retained
earnings). It is recorded once per contact and role, needs the server, and needs
`contacts:opening_balance`.

## Not here yet

- Opening balances in foreign currency.
- The posting engine using a contact's collective account, and auxiliary reports: a contact's
  statement, the auxiliary trial balance, ageing.
- Merging two contacts with history; formats of identity and registration numbers by country.
