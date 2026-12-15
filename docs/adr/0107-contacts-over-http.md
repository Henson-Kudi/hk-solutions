# ADR 0107: Contacts over HTTP, and their collective accounts in the books

- **Status:** Accepted
- **Date:** 2026-12-15
- **Decided by:** Henson: no step-up on any contact route; the time of an edit is the app's, or
  the server's when it sends none; the ledger uses the collective accounts contacts choose, in
  this PR.
- **Relates to:** ADR 0033 (contacts), ADR 0035 (opening balances), ADR 0105 (the books over HTTP)

## Context

Contacts were built and tested (ADR 0033), and no route gave them; core was not even put
together with them. The ledger could post a customer's receivable to the collective account the
customer had chosen, and refuse one that named no customer, but nothing told it which account a
contact had chosen.

## Decision

- **Routes**, under `/contacts`, a prefix of the `business` kind. Every business has them.

  | Route                                                | Does                                  | Needs                      |
  | ---------------------------------------------------- | ------------------------------------- | -------------------------- |
  | `GET /contacts`                                      | lists them, by name, a page at a time | `contacts:view`            |
  | `POST /contacts`                                     | adds one, under the app's own id      | `contacts:create`          |
  | `GET /contacts/:contactId`                           | reads one                             | `contacts:view`            |
  | `PATCH /contacts/:contactId`                         | changes the fields sent               | `contacts:update`          |
  | `POST /contacts/duplicates`                          | the contacts it may be                | `contacts:view`            |
  | `POST /contacts/:contactId/archive`, `/restore`      | archives it, restores it              | `contacts:archive`         |
  | `PUT /contacts/:contactId/accounts/:role/collective` | the collective account it sits under  | `contacts:configure`       |
  | `POST /contacts/:contactId/opening-balance`          | what it owed before HK                | `contacts:opening_balance` |
  | `GET /contacts/numbering`                            | how accounts are numbered             | `contacts:view`            |
  | `PUT /contacts/numbering/:role`                      | a role's prefix                       | `contacts:configure`       |

- **No step-up.** A cashier adds a walk-in customer at the till. Identity documents are kept by
  their own permission, `contacts:kyc`, as ADR 0033 says, and an opening balance posts once per
  contact and role.
- **A contact is created under an id the app makes.** The same request again gives the same
  contact; the same id with other fields is refused (409).
- **When an edit was made is the app's to say** (`occurredAt`), so that edits made offline keep
  the last one of each field (ADR 0033). An app that sends none gets the server's time.
- **Looking for duplicates is a POST**, so that phone numbers and email addresses stay out of
  addresses, and so out of logs. It changes nothing, and needs no `Idempotency-Key`.
- **The list is read a page at a time**, 50 or up to 100, by name as compared without case,
  accents or punctuation. `next` is a mark to send back as `after`.
- **The times each field changed are not given.** They are for syncing devices (plan 6.3).
- **What people do to contacts goes in the business's audit trail**: the fields changed, never
  their values.
- **The ledger now asks contacts which collective account each one has chosen.** A customer's
  receivable posts to that account, or to the one holding `ar.trade` when it has chosen none. A
  receivable or payable line naming no contact is set aside as a posting exception. The ledger's
  part of this, and its failure-path tests, were merged before (ADR 0033); this only connects it.

## Consequences

- Nothing yet says what depends on a contact: no open debt nor employment stops a role being
  dropped or a contact archived. Debts come with balances per contact, employments with HR.
- Each posting asks for the contacts its lines name, one at a time. A posting names few.
- A route to read the audit trail comes in its own PR.
- `core/contacts` and the ledger's wiring need Henson's line-by-line review.
