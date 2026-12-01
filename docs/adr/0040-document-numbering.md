# ADR 0040: Document numbering

- **Status:** Accepted
- **Date:** 2026-12-01
- **Decided by:** Henson
- **Relates to:** plan row 3.9 (core/documents), plan sections 6.3 and 14.4, the country packs'
  `fiscal.legalNumbering`

## Context

The first part of plan row 3.9. Every product numbers its documents: invoices, credit notes,
receipts, quotes, orders, bills. The country packs already say that Cameroon and the UAE number
invoices and credit notes in **one unbroken sequence that never restarts**.

BizTrack, read for its flows:

- **Only sales had real numbers**, `VTE-20261017-0007`. The counter restarted each day, and a till
  working offline added a two-character tag.
- **A till's number that clashed with one taken was silently renumbered by the server**, so the
  printed receipt no longer matched the record.
- **Purchase orders counted rows**, which can repeat.
- **It had no invoices or credit notes**, and nothing about the tax authority.

Cameroon's law, read in the 2026 tax code and the 2026 finance bill:

- **Section M 8 a:** the tax authority (DGI) monitors invoicing electronically, on terms set by a
  ministerial order. The fine equals the value of the invoices concerned.
- **Sections 8 bis and 143:** an invoice outside the DGI's tracking system is not deductible for
  the buyer, and its VAT cannot be reclaimed.
- **Section M 8 e (new in 2026), real-time taxation:** businesses under it use only software the
  DGI approves, and transmit invoices instantly. The fine is 500,000 FCFA per offence.
- **Section 150 (5):** what a VAT invoice must show.
- **The ministerial order** with the technical details (the connection, who gives the number,
  how software is approved) was not found published as of this ADR.

## Decision

### One sequence per series, no daily reset (decided by Henson)

A **series** belongs to a business and a document type, and may belong to one branch. Its
**format** mixes text with tokens:

| Token    | Gives                                                                                |
| -------- | ------------------------------------------------------------------------------------ |
| `{YYYY}` | the year of the document's date                                                      |
| `{YY}`   | the last two digits of that year                                                     |
| `{MM}`   | the month                                                                            |
| `{BR}`   | the branch's code                                                                    |
| `{###}`  | the sequence, padded to as many digits as there are `#` (3 to 10), growing past them |

Rules for a format and a series:

- **Each format has exactly one sequence.** Its other text is capitals, digits and `- _ / .`, at
  most 40 characters.
- **A series restarts each year only when told to**, and only if its format shows the year, so a
  number never repeats.
- **A branch's series shows `{BR}`.**
- **A document uses its branch's series if it has one**, then the business's, then a default:
  - invoices `INV-{######}`, never restarting;
  - credit notes `CN-{######}`, never restarting;
  - receipts `REC-{YYYY}-{######}`, yearly;
  - quotes, orders and bills: their code, the year and five digits, yearly.
- **A document type the country pack numbers in one unbroken sequence keeps to the pack.** Setting
  its series to restart otherwise is refused (`DOCUMENTS_SERIES_LEGAL`).
- **A new format applies from the next number**, and the counter goes on: no number is given
  twice.
- **Once a series has numbered a document, whether it restarts stays as it is**
  (`DOCUMENTS_SERIES_IN_USE`). Otherwise a counter would start again and repeat numbers.

### The server gives the number, inside the document's transaction

A product numbers a document by asking with the document's id, its type, its date and its branch:

- **The same document asked again gets the same number.**
- **The counter is one row**, raised by `insert … on conflict do update`. The row stays locked
  until the transaction ends, so:
  - two documents of a series queue for their numbers;
  - a transaction that fails takes its number back with it.
- **That is what keeps a legal sequence unbroken.** The database refuses:
  - a second number for a document;
  - a number given to two documents of a type;
  - two numbers for one step of a counter.
- **A number given but never used is cancelled, with a reason, and kept.** It is never given
  again, so an unbroken sequence has no unexplained gap. A voided document keeps its number too.
  Voiding is the product's: its document says so.

### Devices number offline with their own numbers, never renumbered (decided by Henson)

- **A device gets a code the first time it leases:** D01, D02, and so on.
- **It leases blocks of up to 1,000 numbers per document type**, by a lease id it makes, so asking
  again gives the same block. Its numbers never restart, so no two of its documents share one.
- **Offline it prints `POS-D07-000123`.** A receipt is `POS`; other types use their own code.
- **That number stays on the document for good.** When the document syncs, the server gives it
  its legal number in sequence, and the document keeps both.
- **Nothing is ever renumbered silently.** A customer who needs the invoice asks for the copy with
  the legal number.

Leasing blocks of legal numbers was rejected: a lost or broken till would leave gaps in a sequence
the law wants unbroken.

### A slot for the tax authority, connected later (decided by Henson)

- **When invoices are built (plan row 5), issuing one goes through a country-pack "fiscal
  authority" step.** Today it does nothing.
- **When the DGI's order and API are known, the Cameroon pack implements it:**
  - submit the invoice;
  - receive the fiscal number or QR code;
  - store it;
  - retry while offline.
- **This PR builds no step.** It would have nothing to submit yet. The decision is recorded here
  so invoices are built around it.
- **HK's approval by the DGI is Henson's business task.** HK does not claim compliance until it is
  approved.

### Permissions

`documents:view` and `documents:configure`:

- the manager and the accountant hold both;
- the viewer holds `view`;
- the owner holds everything.

Products number documents through internal calls, with no person's permission.

## Consequences

- **The use cases**, in `core/documents`:
  - `setSeries`, `assignNumber`, `cancelNumber`, `leaseNumbers` need the server;
  - `listSeries` runs offline.
- **`core/documents` gets six tables:** series, counters, numbers, devices, device counters,
  leases.
- **The server's `NumberingProfiles`** reads the pack's `fiscal.legalNumbering` and core/tenancy's
  branch codes. It is wired with the API (row 3.11).
- **The first two documents of a new type may race.** If they arrive at the same moment, both try
  to create the default series. One wins and the other is refused as a conflict. Its retry, with
  the same document id, gets the next number. A business that sets its series first never sees
  this.
- **A pack whose law restarts a sequence each fiscal year** is restarted each calendar year for
  now. No pack does this yet: Cameroon and the UAE never restart. Fiscal years that start in
  another month get their own counter period when a pack needs it.
- **Templates, PDFs, sharing by link, WhatsApp and email** are the next part of row 3.9.
