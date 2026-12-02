# core/documents

Numbering documents and laying them out. ADR 0040 covers numbering and ADR 0041 covers layouts.

| Lib                              | Runs on    | Holds                                                                                |
| -------------------------------- | ---------- | ------------------------------------------------------------------------------------ |
| `@hk/core/documents/domain`      | anywhere   | Number formats, device numbers, the content model, the HTML renderer                 |
| `@hk/core/documents/application` | anywhere   | `createNumbering`, `createLayouts`, ports, in-memory store, conformance              |
| `@hk/core/documents/infra-pg`    | the server | The numbering and style tables, `PgNumberingRepository`, `PgDocumentStyleRepository` |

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
});
```

- **The page is self-contained HTML.** Print it, save it as a PDF, or show it.
- **Receipts use the till's paper (80 or 58 mm). Every other document is A4.**
- **What the law makes a document show** (its title, NIU/RCCM or TRN, the exempt wording) comes from
  the country pack's `documents.rules`. It can't be turned off.
- **A business sets its colour, logo, footer, payment instructions and till paper**, with
  `setStyle`.
