# ADR 0110: The catalog's items over HTTP

- **Status:** Accepted
- **Date:** 2026-12-17
- **Decided by:** Henson: an item is looked up by a code in the query, not the path; a new item
  is proposed the pack's usual sales tax code when the business charges the tax, and the pack's
  not-liable code otherwise.
- **Relates to:** ADR 0038 (items), ADR 0039 (variants and kits), ADR 0109 (the catalog's
  groundwork over HTTP)

## Context

ADR 0109 gave the catalog's groundwork over HTTP and left items for this PR. Items need what the
catalog calls its profiles: the business's currency, the tax codes an item may carry, and the one
a new item is proposed. Without them the catalog refuses every item.

## Decision

- **Routes**, under `/catalog`, as ADR 0109's.

  | Route                                                            | Does                                                | Needs                 |
  | ---------------------------------------------------------------- | --------------------------------------------------- | --------------------- |
  | `GET /catalog/items`                                             | items by name, 50 a page (100 at most), with `next` | view                  |
  | `GET /catalog/items/lookup?code=`                                | what a scanned or typed code names                  | view                  |
  | `POST /catalog/items`                                            | goods, a service or a kit, under the app's id       | create                |
  | `GET`, `PATCH`, `DELETE /catalog/items/:itemId`                  | reads, changes from the version seen, deletes       | view, update, archive |
  | `POST …/items/:itemId/archive`, `…/restore`                      | archives or restores                                | archive               |
  | `GET`, `POST /catalog/items/:itemId/variants`                    | the variants by number; adds one                    | view, create          |
  | `POST …/variants/preview`                                        | the combinations the values picked would make       | view                  |
  | `POST …/variants/generate`                                       | makes those not made yet                            | create                |
  | `PATCH`, `DELETE /catalog/variants/:variantId`, archive, restore | name, barcode, price or cost; deletes               | update, archive       |

  Each needs `catalog:` and the word shown. Deleting needs `catalog:archive`, as the catalog
  already decided.

- **A kit is an item** of kind `kit`, its parts sent with it; packagings are sent with their goods.
  Neither has routes of its own.
- **The lookup** takes the code in the query: a barcode may hold characters a path cannot. It
  answers the item, and the packaging or variant the code was, or 404. The code matches in any
  letters.
- **The preview** is a POST, for the size of what it is sent, and changes nothing: it needs no
  idempotency key. Generating twice makes nothing more.
- **Money** is a decimal string, never a number. More decimals than the business's currency has
  are refused (422): none for the franc CFA, two for the dirham.
- **Profiles.** The currency is the business's. The tax codes are its country pack's. A new item is
  proposed `defaultSaleCode` when the pack says the business is liable for the tax, from its
  registration answers, and `notLiableCode` otherwise: a business outside VAT is never proposed a
  code that charges it. Any of the pack's codes may still be chosen. No country is named in core:
  the pack judges.
- **Fixed once made**, as ADR 0038 decided: an item's kind, serial kind and code. A change does
  not even name them (400).

## Consequences

- A till can find what it scans, and onboarding can enter a business's items.
- A business that becomes liable for VAT keeps the codes its items carry: changing them is the
  owner's choice, item by item, until a bulk change is asked for.
- What lies outside the catalog still says nothing uses an item (ADR 0109): sales, purchases and
  stock will answer when they come, and then an item they name is archived, not deleted.
- No migration.
