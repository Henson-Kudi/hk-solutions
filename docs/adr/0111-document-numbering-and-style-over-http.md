# ADR 0111: Document numbering and style over HTTP

- **Status:** Accepted
- **Date:** 2026-12-17
- **Decided by:** Henson: two PRs, this one first and files after it; a preview of the style as HTML
  and as a PDF; a stored file is read only through what holds it, so no route here reads one.
- **Relates to:** ADR 0040 (numbering), ADR 0041 (layouts), ADR 0043 (PDFs), ADR 0042 and ADR 0044
  (sharing and sending, left for later)

## Context

core/documents numbers documents, lays them out and turns them into PDFs, but core did not use it
and no route reached it. Onboarding needs a business to choose how its documents are numbered and
how they look, and to see the result, long before any product makes a real document. Sharing and
sending need a product's real documents, which come with sales.

## Decision

- **Routes**, under `/documents`, a prefix of the `business` kind.

  | Route                                                | Does                                                     | Needs           |
  | ---------------------------------------------------- | -------------------------------------------------------- | --------------- |
  | `GET /documents/series`                              | the series set, and each document type's default         | view            |
  | `PUT /documents/series/:documentType`                | sets a series, business-wide or for a branch             | configure       |
  | `GET`, `PUT /documents/style`                        | the style, or HK's default at version 0; saves all of it | view, configure |
  | `GET /documents/style/preview?type=&format=&locale=` | a sample invoice or receipt, as HTML or a PDF            | view            |

  Each needs `documents:` and the word shown: as the roles already grant it, the owner, the manager
  and the accountant set them, and the viewer reads them. **A cashier has no `documents:view`**, so
  not even the preview: this PR keeps the grants as they are.

- **A change carries the version seen** (409 when it has moved on). What the law says of a series
  stays as numbering already judges it: Cameroon's invoices never restart (422).
- **The defaults are listed** with the series set, so a settings page shows every document type
  without a list of its own.
- **The sample** is made up in the business's own name, currency, numbering and style: two lines,
  taxed with the code a new item of the business is proposed (ADR 0110), worked out by the pack's
  tax engine. Its legal mentions are the pack's (NIU and RCCM on a Cameroonian VAT payer's invoice).
  It is stamped **SAMPLE** (SPÉCIMEN), a new document status, and says in its notes it is worth
  nothing. Sharing refuses a sample as it refuses a draft. Its number is the series' first.
- **The preview page** is sent with a Content-Security-Policy that runs nothing and loads nothing
  but inline styles and data images, with `nosniff` and `no-store`.
- **PDFs** come from Gotenberg when `GOTENBERG_URL` is set: the local stack sets it. Without it, or
  when Gotenberg does not answer, a PDF is **503** (`DOCUMENTS_PDF_UNAVAILABLE`: try later); a page
  Gotenberg refuses is **502** (`DOCUMENTS_PDF_FAILED`). Both errors are of the invariant kind,
  which would answer 500 and hide the reason, so core gives them their own status. The PDF is made
  after the page's transaction has ended.
- **A logo** must be a stored image of the business to be saved, as layouts already checks; core
  reads the file table for it. The preview shows no logo until core reads files' bytes, in the
  files PR.

## Consequences

- Onboarding can set the numbering and the look of a business's documents and show it.
- No route gives a number: products number their documents through internal calls, when they come.
- Sharing, sending and the PDF of a real document wait for the products' documents.
- No migration: the tables were already in core's schema.
