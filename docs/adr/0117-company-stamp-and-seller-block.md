# ADR 0117: The company stamp, and the seller block from what is stored

- **Status:** Accepted
- **Date:** 2026-12-18
- **Decided by:** Henson, 2026-12-03 (the stamp beside the logo in the document style, printed on
  invoices and quotes when set) and 2026-12-18 (part 4 of ADR 0114). Points 2 to 6 are choices
  made while building it, for review in the PR
- **Relates to:** ADR 0114 (the fields, and the stamp stored like the logo), ADR 0115 (business and
  branch details), ADR 0111 and ADR 0112 (the document style, its preview, files read through their
  owner), ADR 0041 (a document as one self-contained page)

## Context

ADR 0114's last part puts a company stamp in the document style, and fills a document's seller
block from the details now stored. Row 3.12 is done when an invoice's seller block prints from what
is stored, and a branch without its own address prints the business's. No real invoice is made yet:
sales comes later. The style's sample is the one page that shows a seller block today.

## Decision

1. **The stamp is a second image of the document style,** `stampFileId`, stored and checked like
   the logo. A newly chosen one must be an image stored in the business. Its bytes are read only
   through the style, `GET /documents/style/stamp`, with `documents:view`, like the logo
   (ADR 0112). Migration 0014 adds the column, empty for every style there is.
2. **The stamp prints at the end of every full-page document,** after the totals and before the
   payment instructions and the footer, at the end side of the page. It is never printed on a till
   receipt. Henson's note named invoices and quotes; the rule follows the payment instructions,
   which are on every A4 document too: credit notes and orders carry the stamp in Cameroon as
   well. It is at most 35 mm high. An image that is not a PNG, JPEG, WebP or GIF data URL is not
   shown, as for the logo.
3. **The seller block is built from the stored details.** It holds:
   - the legal name, or the trading name when there is none;
   - the address, by the lines of the country's format (`B.P. 4321, Douala`);
   - the phone, grouped as its country groups it (`+237 6 77 23 45 12`);
   - the email;
   - the website, without `https://`;
   - the registration values, from which the country's print rule picks.

   A detail not set is left out.

4. **A branch's details come first, field by field,** each it has not set being the business's
   (ADR 0115). The style preview takes an optional `branchId`; a branch the person may not work in
   is not found. Sales will build its documents' seller block the same way, from the branch the
   sale is made in.
5. **The details are read before the page's unit of work,** in tenancy's own, as the logo's bytes
   are read before it: one service's transaction is never opened inside another's.
6. **Printing a phone number** is comms' `formatPhoneForPrint`, with the same library that checks
   numbers. A number it does not know is printed as stored, never dropped.

## Consequences

- The document style has one more field. A client that saves the style sends `stampFileId`, null
  for none. Nothing calls these routes yet (ADR 0111).
- Row 3.12's "done when" is met on the sample. Sales' real documents use `sellerBlockOf` when they
  come.
- ADR 0114 is complete.
