# ADR 0024: Tenancy: accounts and businesses

- **Status:** Accepted
- **Date:** 2026-11-28
- **Decided by:** Henson
- **Relates to:** ADR 0003 (tenancy and row-level security), ADR 0013 (the audit chain), ADR 0020
  (access; `provisionBusiness` was built for this), ADR 0021 (invites; the business's name)

## Context

Plan row 3.3 is `core/tenancy`: "tenants, businesses, branches, warehouses registry, business
settings with branch overrides". Its tests of done are "a branch override wins; a business in
`SETUP` is locked for non-owners".

The plan's model (section 2): an Account (the subscriber) holds Businesses; a Business is one
legal entity with a country, a currency, a chart of accounts and a fiscal year; a Business has
Branches. Section 8.1 has the business in status `SETUP` "until the chart and products steps are
complete", locked for non-owners as in BizTrack. Section 9 says anything that depends on the
country is asked of its country pack.

The row is delivered in three pull requests. This is the first: accounts and businesses.
Branches and warehouses, then settings, follow.

## Decision

### A business's row is behind row-level security; the account's is not

`businesses` has the tenant columns and the tenant policy. Its `id` is its own `business_id`
(the database checks it), so each business sees exactly one row: its own. The row holds tax and
trade register numbers, and belongs behind the wall.

`tenants` (the plan's "Account") is a global table, the only one here. An account exists before
its first business and spans all of them, so it cannot belong to one. It holds a name, its
owner's id and a count of its businesses, and nothing about any business. It is written inside
the tenant transaction that creates a business and read in a system transaction, like
`user_businesses` in ADR 0020.

There is deliberately no list of an account's businesses outside the businesses. A person's
businesses are already listed by identity (`listBusinesses`), which is the only list anything
needs today.

### Creating a business is one transaction, across tenancy and identity

`createBusiness` creates, together or not at all:

- the account, when it is the person's first business (or one more place in an account they
  own);
- the business, in status `SETUP`;
- its eight built-in roles and its owner's membership, by calling identity;
- the audit event.

Tenancy does not import identity. It declares a port, `BusinessAccess`, with one method, and
identity's `provisionBusiness` is plugged into it where the service is assembled. Identity's
unit of work joins the tenant transaction tenancy has open, so the two commit as one. A test
makes identity do its work and then fail, and checks that no account, business, role or
membership remains.

In the other direction, identity's invites ask for a business's name through a port (ADR 0021).
Tenancy answers it with `businessName`.

### What a business is, is checked against its country's pack

The country names a pack. From the pack come: the legal forms to choose from, the currencies the
books may be kept in (the first is the default), the usual start of the fiscal year, and the
registration fields to ask for, each with its own validator. Nothing in tenancy mentions a
country. Its tests run against a country invented for them, so that a real pack gaining a field
changes no tenancy test.

Registration values are ID numbers. An error names the field's key and why it failed, never the
value, and not even an unknown key that came from outside. The audit trail records which fields
changed, never to what.

### What may change later

- The **country** never: no use case takes it, and the update statement does not include it.
- The **currency** never: the books are kept in it.
- The **fiscal year start** and the **accounting basis** only during set-up: periods and reports
  are built on them. Changing them later needs a use case of its own, with the ledger's
  agreement.
- The name, legal name, legal form and registration details at any time.

### Set-up, and the lock

A business has two set-up steps, `chart` and `products`, as the plan says. Finishing the last
one makes it `ACTIVE`, in whichever order they are done. An open business never goes back.

While a business is in `SETUP`, only its owner may enter. `openBusiness` is the gate: the
gateway calls identity's `authorize` (is this person a member, and what may they do?) and then
`openBusiness` (may they be in this business now?). A member with every permission is still
refused until set-up is finished; the owner is not.

Only the owner finishes a set-up step. Onboarding (row 3.10) will call it as the owner.

### Use cases take a person identity has already vouched for

Tenancy's use cases take an `Actor`: the user's id, whether they are the owner, and their
permissions. That is what identity's `authorize` returns and what the plan has the gateway put
in the internal token (section 13). Tenancy trusts it and does not look it up again.

One permission is added, `business:update`, held by the owner alone by default. There is no
`business:view`: whoever may enter a business may see what it is.

### Limits

A person may own 5 accounts, and an account may hold 20 businesses. A plan may allow fewer; that
is for entitlements. The place in an account is claimed in one statement that checks and counts
together, so the last place cannot be given twice. The limit on accounts per person is checked
before the transaction and can be passed by one under a race; it is a guard against runaway
creation, not a billing rule.

## Consequences

- Two tables need Henson's line-by-line review: `tenants` and `businesses`.
  `TENANCY_GLOBAL_TABLES` lists `tenants`; `businesses` is not on it and must never be.
- Three new libs: `core/tenancy/{domain,application,infra-pg}`. The first two run on Hermes.
- A business's registration is stored as `jsonb`, which does not keep the order of keys. The
  conformance suite compares businesses with the keys sorted.
- There is no status for a business the platform has suspended. When the back office needs one,
  it is a new status and a new check constraint.
- Reading the businesses of an account that the person is not a member of (for our own back
  office) is not possible from here, by design.

## Open

- **A business's time zone.** Trading days and period ends depend on it, and the country pack
  has no default time zone yet. It should come from the pack; that is a change to the pack
  interface, to be made before the ledger's periods (row 3.6).
- **Changing the fiscal year or the accounting basis of an open business.**
- **Closing or deleting a business, and transferring an account** to another owner.
- **Which legal entity types need which registration fields.** The Cameroon pack marks the
  taxpayer number as required for every business; an informal trader may not have one. That is
  the pack's rule to change, with an accountant.
- **Limits by plan** on businesses per account: entitlements (row 3.9).
