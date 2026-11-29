# ADR 0034: Customers' and suppliers' accounts in the ledger

- **Status:** Accepted
- **Date:** 2026-11-29
- **Decided by:** Henson
- **Relates to:** ADR 0029 and 0030 (the ledger), ADR 0031 (reclass and revaluation), ADR 0033
  (contacts, and their auxiliary accounts)

## Context

ADR 0033 gives each customer and each supplier an auxiliary account beneath a collective account
of the chart (SYSCOHADA 411 and 401, and others like them). For that to hold, the ledger has to
keep each contact's share of those accounts apart, and has to post to the collective account a
contact has chosen. Before this decision it did neither:

- a receivable always went to the account holding `ar.trade`, a payable to the one holding
  `ap.trade`;
- a line could name a contact, but did not have to, so what customers owe in total could differ
  from what the lines that name them add up to;
- balances were kept per account, period, branch and currency: a customer's balance had to be
  added up from every line.

Henson asked for the rule to hold for every business: "every contact needs a statement which
shows their account with us and details everything about their balance with us or our balance
with them".

## Decision

### Which accounts are customers' and suppliers' accounts

An account is a **customers' account** when it holds `ar.trade` or `customer_advances`, or has
the same type and subtype as an account that does. It is a **suppliers' account** when it holds
`ap.trade` or `supplier_advances`, or has the same type and subtype as one that does.

So 4112 (group companies), which holds no role, is a customers' account because it is an account
of receivables like 4111. The subtypes are the country pack's (the ledger names no subtype), and
each pack gives these four roles subtypes of their own (`AR`, `AP`, `CUSTOMER_ADVANCES`,
`SUPPLIER_ADVANCES` in Cameroon and the UAE).

### Every line on one names its contact

A journal line on a customers' or suppliers' account **must name a contact**, whoever writes it:
the posting engine, an accountant entering a journal by hand, reclass, revaluation. A line that
names none is refused (`contact_missing`). For an event, that is a posting exception naming the
line, kept for an accountant like any other.

The engine keeps the contact on such a line even when the posting rule does not copy it.

The rule is always on, in every country: it is not a pack option. The auxiliary ledger then always
adds up to the collective account.

The ledger does not check that the contact exists, nor that it holds the customer or supplier
role. An event is a fact the product has already accepted. The product checks the contact when
the document is made (a sale is to a customer).

### A receivable goes to the collective account its contact has chosen

A contact's customer account may sit under another collective account than the role's (ADR
0033). When an event's receivable names such a contact, **the engine posts it to that account**,
and a payable likewise for a supplier. The ledger reads these choices through a port
(`CollectiveAccountsReader`, which core/contacts gives) for the contacts the event names. Without
one, or for a contact that has chosen none, the role's account is used.

Only receivables and payables follow the contact's choice. Advances stay on the account that
holds the advances role, as SYSCOHADA keeps them (4091, 4191).

A chosen account that is not in the chart, is archived or cannot be posted to is a posting
exception, as the role's account would be.

### Each contact's share is a balance of its own

Stored balances are kept per **account, period, branch, currency and contact**: a line that names
a contact adds to that contact's balance. A line that names none adds to the balance with no
contact, as before.

When asked what accounts hold, the ledger sums each account across its contacts, as before.
Asked for **each contact's share** (`byContact`), it gives the share with no contact first, then
each contact's, by contact. Reclass and revaluation ask for each share:

- **moving a balance** to another account moves each contact's share under their own name;
- **revaluing** foreign money books each contact's difference under their own name. The gain or
  loss is still one line per branch and class.

On PostgreSQL the contact is the column `contact_key` of `account_balances`: the contact's id, or
the empty string for no contact. It is not null so that the unique key (business, account,
period, branch, currency, contact) treats "no contact" as one value. PostgreSQL 15 can do that
with `NULLS NOT DISTINCT`, but our version of Drizzle cannot declare it. A check refuses anything
that is neither empty nor an id.

## Consequences

- **The merged ledger tests were changed only to name contacts** (decided by Henson, 2026-11-29):
  their receivable, payable and advance lines name a made-up customer or supplier, and no expected
  amount changed. The golden report files are byte-for-byte as they were. The PRs list each change.
- A contact's statement and the auxiliary trial balance can now read each contact's balance
  directly. They come in their own PR, as does aged receivables (plan row 5).
- Contact opening balances can post through the ledger (next PR).
- Revaluing many customers' accounts gives one line per customer: the FX journal grows with the
  number of foreign-money customers.

## Open

- Wiring core/contacts as the `CollectiveAccountsReader` in the API (row 3.11, with the services).
- Moving a contact's balance when they change collective account: today a change applies to the
  postings that follow it, as a prefix change does (ADR 0033).
