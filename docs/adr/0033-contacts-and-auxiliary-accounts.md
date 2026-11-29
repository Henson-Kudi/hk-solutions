# ADR 0033: Contacts, and the auxiliary accounts of customers and suppliers

- **Status:** Partly superseded by 0035 (opening balances)
- **Date:** 2026-11-30
- **Decided by:** Henson
- **Relates to:** ADR 0027 (the chart of accounts), ADR 0029 and 0030 (the ledger), ADR 0032
  (reports; aged receivables wait on this)

## Context

Plan row 3.8: `core/contacts`, "one contact, many roles; KYC fields; opening balances posting to
the ledger". BizTrack's contacts are the reference for flows: a contact is a customer, a supplier
or both; its name is unique in the business; its opening balance is a debt row.

Three things BizTrack could not tell us, because it has no ledger:

1. How a contact who is both a customer and a supplier is kept in the books.
2. How each customer's and supplier's own balance relates to the chart of accounts.
3. What an opening balance posts against.

## Decision

### One contact, several roles

A contact is the business's one record of who someone is and how to reach them: a person or an
organisation, a name, phone numbers, email addresses, an address, registration numbers, notes,
and an identity document. Its roles say what it is to the business: **customer**, **supplier**,
**employee**, any of them together. What each role needs beyond that is kept by the module that
uses it: what a customer owes by the ledger, an employment by the HR product.

- **Logging in is not a contact role.** A user account belongs to the person, across every
  business they work in; a contact belongs to one business. A member of staff may have both,
  linked, but they stay separate: a business never changes the phone a person logs in with.
- **Contacts belong to one business.** The same person buying from two businesses is two
  contacts, and neither business sees the other's.

### Customers and suppliers have auxiliary accounts (Way 2)

The chart keeps **one collective account** for customers (411 in SYSCOHADA) and one for
suppliers (401). Each customer and each supplier has its own **auxiliary account**, kept apart
from the chart: the lines of the collective account that name that contact. The collective
account always equals the sum of its auxiliary accounts.

This is what SYSCOHADA and French practice call _comptes collectifs_ and _comptabilité
auxiliaire_, and what SAP, Sage and Odoo do. We rejected one chart account per customer (4111
Customer A, 4112 Customer B):

- in SYSCOHADA, 4111, 4112 and 4114 already mean _Clients_, _Clients-Groupe_ and _Clients, État
  et collectivités publiques_; the sub-accounts of 411 classify customers by kind, they do not
  number them (Acte uniforme, compte 41, subdivisions and commentaires);
- a business with thousands of customers would have thousands of chart accounts;
- a cashier adds a customer offline, and the chart changes only online.

**A contact who is both a customer and a supplier has two auxiliary accounts**, one under each
collective account. SYSCOHADA says so in so many words: only the sales go to the customers'
account, the other operations to the accounts they concern (comptes 40 and 41, commentaires).
The two are never netted silently: settling one against the other is an explicit journal (debit
401, credit 411), for the smaller amount.

### Auxiliary account numbers

- A number is **a prefix, a dash, and a sequence** of at least five digits: `4111-00042`. One
  sequence per role and business, with no gaps.
- **The default prefix is the code of the collective account**: the account holding the role's
  posting role (`ar.trade` for customers, `ap.trade` for suppliers).
- **The merchant may set another prefix** (letters and digits, up to 12). It applies from the
  next account on and never renumbers an existing one. Clearing it returns to the default.
- The dash keeps two prefixes from ever giving the same number ("C" and 100001 is `C-100001`,
  "C1" and 1 is `C1-00001`). A unique index stands behind it.
- **Numbers are given by the server.** A contact created offline waits for its number: two
  devices cannot share one sequence safely.
- An account whose role is taken away is kept, with its number, so the role coming back finds it
  and no number is ever used twice. The employee role carries no account yet: staff accounts
  (class 42) come with HR.

### Each auxiliary account names its collective account

By default, the account holding the role's posting role. A group company may instead be kept
under 4112, a public body under 4114: any active, postable account of the same type that is not
a branch's own. **The ledger does not yet use it**: the posting engine still posts a receivable to
the account holding `ar.trade`. Making it post to the contact's collective account, and refusing a
receivable or payable line with no contact, is the next ledger change, money path, tests first.

### Duplicates warn, never refuse

Names are not unique: two different people may share one. Before a contact is saved, the client
asks for possible duplicates: the same phone number, email address or registration number, or a
name that reads the same without case, accents or punctuation. The person decides. A contact is
never refused for being like another, so a contact created offline is never rejected at sync for
it. (BizTrack refused a second contact with the same name.)

### Offline, and edits from two devices

Creating, editing, reading, listing and looking for duplicates work offline. Archiving and
restoring (they ask other modules what depends on a contact), and anything about accounts and
numbering, need the server.

A contact is created with an id made on the device, so a command sent twice creates one contact.
When two devices edit the same contact, **each field keeps the edit made last on its device's
clock**, whatever order the edits arrive in (plan 6.3). Every field carries the time of its last
change. The audit trail records which fields an edit changed and which it lost to a later one,
with their times, not their values.

### What contacts refuse

- A contact has at least one role.
- A role cannot be dropped, nor a contact archived, while something depends on it: an open debt,
  an employment. Other modules say what, through a port; until they exist, nothing does.
- An archived contact is not edited until it is restored. There is no delete.

### Personal data

Phone numbers, email addresses, names and identity document numbers are never written in an
error, a log or the audit trail. **The identity document needs its own permission**,
`contacts:kyc`, to see and to change: without it a contact is shown without one, and says so.

### Identity documents are the country pack's

Each pack lists the identity documents a business there records: in Cameroon the national
identity card (CNI), the receipt given while one is being made, a passport, a residence permit,
a driving licence; in the UAE the Emirates ID, a passport, a residence visa, a driving licence.
Their number formats are not checked yet.

### Permissions

A new core resource, `contacts`, with `view`, `create`, `update`, `archive`, `kyc` and
`configure` (numbering and collective accounts). By default: the manager has all; the
accountant views, creates, edits and configures; the **cashier views and creates**, so a walk-in
customer can be added at the till; the storekeeper views; the HR officer views, creates and
edits; the viewer and the external accountant view.

## Consequences

- Row 3.8's contacts are in place except opening balances.
- **Opening balances** come next, in their own PR. They post through the ledger against a new
  system role for opening-balance equity, held by an account in each country's template, which
  the accountant confirms. (Decided by Henson, 2026-11-30.)
- **The posting engine** must learn to post to a contact's collective account, and the ledger to
  give auxiliary balances (a contact's statement, the auxiliary trial balance, ageing).
- A customer with a credit balance at year-end is shown as a liability (SYSCOHADA 4191). That
  needs balances per contact, which the auxiliary ledger gives.

## Open

- Merging two contacts that both have history.
- Number formats of identity documents and registration numbers, by country.
- Keeping identity documents encrypted at rest, and how long they are kept.
- A contact's credit terms and credit limit: with sales.
