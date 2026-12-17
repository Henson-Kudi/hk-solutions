# ADR 0114: Business, branch and contact details, and how an address is written

- **Status:** Accepted
- **Date:** 2026-12-17
- **Decided by:** Henson, on 2026-12-03 (the fields) and 2026-12-17 (the two points below)
- **Relates to:** ADR 0025 (tenancy: its open point on a branch's address, phone and opening
  hours, closed here), ADR 0033 (contacts), ADR 0111 and ADR 0112 (the document style and its
  logo)

## Context

An invoice must show the seller's address (Cameroon: CGI art. 150; UAE: Federal Decree-Law 8 of
2017, art. 59), yet core stores no address for a business, none for a branch, and only free text
for a contact. Henson settled the fields on 2026-12-03:

- the business's address, phone, email and website, as a setting;
- a branch may set its own address, phone and opening hours, each falling back to the
  business's when the branch sets none;
- contacts gain a country, a structured address and an attention line;
- a company stamp image beside the logo in the document style;
- in the UAE, the trade licence number and the authority that issued it.

The design left one detail for when the row is built: which parts of an address each country
shows.

Neither Cameroon nor the UAE uses postal codes. Mail goes to a P.O. box ("boîte postale") in a
town or an emirate, and a place is found by its district and, often, a landmark.

## Decision

1. **One address shape for a business, a branch and a contact.** It has seven parts: two street
   lines, area (district, _quartier_), city, region, postal code and P.O. box. The country's
   pack says which parts are shown, in what lines they are printed, what each is called in
   English and French, and which are required. A part may hold a fixed list. A part the format
   does not show cannot be stored. An address with nothing filled is no address.
   - **Cameroon:** street lines; _quartier_; _B.P._ and town on one line, the town required; the
     region, from the ten regions.
   - **UAE:** street lines (building, unit and street); area and city; P.O. Box; the emirate,
     required, from the seven emirates.
   - **Any other country**, for a contact abroad, gets a generic format: every part, postal code
     included, as free text, none required.
2. **The address's country is not one of its parts.** A business's and its branches' country is
   the business's. A contact holds its own, as any ISO 3166-1 country, and defaults to the
   business's. The kernel holds the list of ISO codes. Names come from the platform in the
   user's language.
3. **Errors name the part, never its value.** An address is personal data.
4. **The UAE emirate is held twice.** The emirate in the legal details is the one that licensed
   the business. The emirate in the address is where the business is. They are often the same,
   so a screen starts the second from the first, but a business licensed in one emirate may
   work from another (Henson, 2026-12-17).
5. **The trade licence number and its issuing authority** are two more optional entries in the
   UAE's registration list, taken as text. Each emirate's economic department and each free
   zone authority numbers licences its own way. Whether an invoice prints them is for the UAE's
   e-invoicing (phase 9).
6. **The business has default opening hours** that its branches inherit unless they set their
   own (Henson, 2026-12-17). A business with one shop sets them once.
7. **Business and branch details live in tenancy's settings**, which already resolve each field
   from the business and then the branch. Email and website are the business's only.
8. **Contacts keep their `address` and `city` columns**, as the first street line and the city,
   and gain the other parts, the country and the attention line beside them. Nothing is dropped
   or renamed.
9. **The stamp** is stored and checked like the logo (ADR 0112): an image file held by the
   document style.

Four PRs:

1. the address format in the packs, and the UAE licence fields (this ADR ships here);
2. business and branch details over HTTP;
3. the contact's country, address and attention line;
4. the stamp, and the seller block of a document filled from what is stored.

## Consequences

- Every pack must now describe its addresses. The conformance suite checks the format like any
  other part of a pack.
- A contact's API `address` changes from a line of text to a set of parts. Nothing calls the API
  yet.
- ADR 0025's open point on a branch's address, phone and opening hours is closed.
- The exact parts follow commercial guides and real addresses, not an official postal standard.
  Postes du Cameroun publishes none that could be found, and Emirates Post's describes the P.O.
  Box and emirate. A part can be shown, hidden or renamed later by changing the pack alone.
