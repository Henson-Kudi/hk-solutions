# core/documents

Numbering documents, laying them out, and sharing them. ADR 0040 covers numbering, ADR 0041 layouts, ADR 0042 share links, ADR 0043 PDFs, and ADR 0044 sending.

| Lib                                  | Runs on    | Holds                                                                                |
| ------------------------------------ | ---------- | ------------------------------------------------------------------------------------ |
| `@hk/core/documents/domain`          | anywhere   | Number formats, device numbers, the content model, the HTML renderer                 |
| `@hk/core/documents/application`     | anywhere   | `createNumbering`, `createLayouts`, ports, in-memory store, conformance              |
| `@hk/core/documents/infra-gotenberg` | the server | `createGotenbergPdfRenderer`: PDFs from Gotenberg                                    |
| `@hk/core/documents/infra-pg`        | the server | The numbering and style tables, `PgNumberingRepository`, `PgDocumentStyleRepository` |

## Numbering

```ts
const { number } = await numbering.assignNumber({
  scope,
  documentType: 'sales.invoice',
  documentId: invoice.id, // asked again, the same number
  date: '2026-03-15',
  branchId: null,
});
```

- **Call it inside the document's own transaction.** A failed transaction gives its number back, so
  a legal sequence stays unbroken.
- **A number that was given but never used is cancelled with a reason**, and kept.
- **Devices lease blocks of provisional numbers** (`POS-D07-000123`) to number while offline.

## Layouts

```ts
const html = await layouts.renderDocument({
  scope,
  content, // a DocumentContent: amounts as decimal strings
  locale: 'fr',
  logoSrc, // the logo as an image data URL, or null
  stampSrc, // the company stamp the same way; left out for none
});
```

- **The page is self-contained HTML.** Print it, save it as a PDF, or show it.
- **Receipts use the till's paper (80 or 58 mm). Every other document is A4.**
- **What the law makes a document show** (its title, NIU/RCCM or TRN, the exempt wording) comes from
  the country pack's `documents.rules`. It can't be turned off.
- **A business sets its colour, logo, company stamp, footer, payment instructions and till paper**,
  with `setStyle`. The stamp prints at the end of a full-page document, never on a till receipt
  (ADR 0117).
- **The seller block is built from what is stored** (ADR 0117): the address the way the country
  writes one, the phone, the email and the website, from a branch's details where it set them and
  the business's otherwise.

## Sharing

```ts
const { url } = await sharing.shareDocument({
  scope,
  actorUserId, // the product has checked this person may see the document
  documentType: 'sales.invoice',
  documentId: invoice.id,
});
// url: https://app.example/d/hkd_… : shown once, only its hash is kept

const html = await sharing.openShared({ token }); // public: no business, no sign-in
```

- **A link works until it is revoked.** Each share makes a new link.
- **Opening shows the document as it is now**, so a voided one is stamped.
- **A draft or a sample is never shared.** A sample (status `SAMPLE`, stamped SAMPLE) is what
  core's style preview shows a business (ADR 0111).
- **Every failure answers `DOCUMENTS_SHARE_NOT_FOUND`**: unknown, malformed or revoked links, and
  documents that are gone or back to a draft.
- **`document_share_tokens` is the one documents table outside row-level security.** It holds only
  the token's hash, the business and the link.

## PDFs

```ts
const pdfs = createPdfs({ layouts, sharing, renderer: createGotenbergPdfRenderer({ url }) });

const bytes = await pdfs.renderPdf({ scope, content, locale: 'fr', logoSrc });
const shared = await pdfs.openSharedPdf({ token }); // public, like openShared
```

- **A PDF is made from the same page**: A4 at its own size; a receipt one page of the roll's width.
- **It is made when asked, never stored.**
- **Failures say whether to retry:** `DOCUMENTS_PDF_UNAVAILABLE` (`retry: later`) or
  `DOCUMENTS_PDF_FAILED` (`retry: never`).
- **Gotenberg runs locked down in its own container:** `pnpm infra:up` starts it on 127.0.0.1:30100.

## Sending

```ts
// The merchant's own WhatsApp or mail app, with the message filled in:
const { appLink } = await sending.prepareSend({ ...request, channel: 'own_whatsapp', to: phone });

// Through HK's provider:
const send = await sending.sendDocument({ ...request, channel: 'whatsapp', to: phone });
// send.status: 'ACCEPTED' | 'FAILED' | 'UNKNOWN'
```

- **What is sent is a link**, made for that sending and revocable on its own.
- **A missing or malformed address is refused**, never skipped.
- **A timeout is UNKNOWN**, and is never sent again on its own. A request id asked again gives the
  same sending.
- **The address is kept masked.** The message and the link are not kept.
