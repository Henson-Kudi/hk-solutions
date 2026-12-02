# ADR 0041: Document layouts

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** Henson
- **Relates to:** ADR 0040 (numbering), plan row 3.9 (core/documents), the country packs

## Context

The second part of plan row 3.9: what an invoice, credit note, receipt or quote looks like on paper,
on screen and as a PDF. Sharing by link, PDFs on the server, WhatsApp and email come in the next part.

BizTrack, read for its flows:

- **Receipts** were HTML for 58 mm and 80 mm thermal printers.
- **Purchase orders** were A4 HTML turned into PDFs by a headless browser.
- **Some labels were hard-coded in French** ("Reçu", "NIU :") whatever the language.
- **A voided receipt looked like a valid one.**

What the law makes a document show:

- **Cameroon, tax code Section 150 (5),** read in the 2026 edition. A VAT taxpayer's invoice shows:
  - the NIU of the supplier and of the customer;
  - the supplier's name, address and RCCM;
  - the price excluding tax, the rate and amount of tax, and the total;
  - "exonéré" or "pris en charge par l'État" per product, where it applies.
- **Only a business on the régime réel is liable to VAT** (Section 132).
- **The UAE, VAT Executive Regulation Article 59,** read on 2026-11-28 (`docs/country-packs/ae.md`).
  A tax invoice shows:
  - the words "Tax Invoice";
  - the supplier's TRN, and the customer's TRN where the customer is registered;
  - per-item prices, tax rate and amount, and the totals in AED.
- **Only a VAT-registered business issues tax invoices** in the UAE.

## Decision

### One layout, everywhere (decided by Henson)

Shared code turns a document's content into **one self-contained HTML page**:

- **a till prints it;**
- **a phone or the desktop saves it as a PDF**, offline (Expo and Electron both print HTML to PDF);
- **the server turns the same page into a PDF** (next part, with Gotenberg in its own container, so
  no browser runs inside the API).

The page:

- **escapes every text**, since much of it was typed by people;
- **loads nothing from elsewhere** (no fonts, scripts or remote images). A logo comes in as an image
  data URL, so a PDF made next year matches one made today, and opening a document tells no one
  anything;
- **is marked `dir="rtl"` for right-to-left languages**, and its styles use start and end, never
  left and right;
- **stamps a voided document** ANNULÉ / VOIDED, and a draft BROUILLON / DRAFT;
- **shows the provisional number a device gave offline** beside the legal number (ADR 0040), or
  says the number comes when the document is issued.

### Paper

- **A4 for every document**, with lines in a table.
- **The till's paper, 80 mm or 58 mm, for receipts**, with each line stacked: description, then
  quantity × price and the amount. Payment instructions stay off receipts.
- **A caller may ask for another size** for any document.

### Set layouts and business settings (decided by Henson)

A business sets:

- an accent colour (`#RRGGBB`);
- a logo, a stored image;
- a footer and payment instructions, up to 500 characters each;
- its till's paper.

The layouts themselves are HK's. A full template designer may come later. It was not built now
because it is much larger, and a business could remove what the law requires.

### The law's mentions come from the country pack

A pack's new `documents.rules` say, per document type:

- **the title** ("Facture", "Tax Invoice");
- **which of the business's registration fields print** (NIU and RCCM; TRN);
- **which of the customer's tax numbers print**, under the same keys (`niu`, `trn`);
- **the wording beside an exempt line**;
- **which businesses the rule covers**: those whose registration field holds a value.

The two packs:

| Pack | Rule covers                  | Title                         | Seller    | Customer | Exempt  |
| ---- | ---------------------------- | ----------------------------- | --------- | -------- | ------- |
| CM   | `tax_regime` is `real`       | Facture / Avoir               | NIU, RCCM | NIU      | Exonéré |
| AE   | `vat_status` is `registered` | Tax Invoice / Tax Credit Note | TRN       | TRN      | —       |

- **What the law requires can't be hidden by a setting.** A document the law does not cover gets
  HK's own title and prints no registration numbers.
- **Each rule carries a source note** and is listed by `findUnconfirmedValues` until an accountant
  confirms it.

### Amounts are shown without numbers

- **Amounts, quantities and rates arrive as decimal strings and are shown by moving characters**,
  never through a JS number.
- **Nothing is rounded when shown.** An amount with more decimals than its currency is refused,
  since rounding is the money code's job.
- **Each language has its own format:**
  - English: `1,250,000`, `19.25%`;
  - French: `1 250 000` (narrow no-break space), `19,25 %`;
  - Arabic: shown as English until the app's Arabic text is written.
- **Dates are shown day first**, 15/03/2026, in every country HK serves.

### Permissions

- **Reading the style** needs `documents:view`, and works offline.
- **Setting it** needs `documents:configure`, and needs the server.
- **Products and apps render** the documents they may already show.
- **The audit records which style fields changed, not their text**, because a footer may hold a
  phone number.

## Consequences

- **`core/documents/domain` renders.** `core/documents/application` has `getStyle`, `setStyle` and
  `renderDocument`. `core/documents/infra-pg` gets a `document_styles` table, one row per
  business.
- **The labels live in `core/documents`** until the shared i18n catalogue exists (plan phase 4),
  like the message wording in core/identity.
- **Not shown yet:**
  - "pris en charge par l'État", because no Cameroon tax code has the State bear the tax;
  - the UAE reverse-charge statement (Article 59 (1) l), whose wording is an open question in
    `docs/country-packs/ae.md`;
  - Arabic titles.
- **The UAE tax credit note's particulars (Article 60) were not read.** Its rule prints the same
  numbers as an invoice, and its source note says so.
- **The server's `LayoutProfiles`** reads the pack's rules with each field's label, and core/files
  for the logo. It is wired with the API (row 3.11).
- **UAE e-invoicing from 2027** sends business-to-business invoices as structured XML through an
  Accredited Service Provider (Ministry of Finance guidelines, 25 November 2026). The page here is
  the human-readable copy. The electronic invoice is the fiscal-authority step of ADR 0040.
