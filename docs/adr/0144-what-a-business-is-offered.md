# ADR 0144: What a business is offered

- **Status:** Accepted
- **Date:** 2027-01-02
- **Decided by:** Henson, 2027-01-02, for row 4.3: a new read route first, then the products
  screen; the starting set ticked by the person's role; monthly or yearly on the screen.
- **Decides:** how a screen learns which of HK's products a business may choose, at what price,
  and for how long it may try them.
- **Relates to:** ADR 0049 (price books, quotes, starting a subscription), ADR 0101 (what a
  business has and pays, over HTTP), plan sections 8.1 and 11, plan row 4.3 (part c3).

## Context

The products step of onboarding lists HK's products with a price each, works out the total as
the person ticks and unticks, and says how long the trial lasts. `GET /billing/quote` prices a
selection, and `POST /onboarding/products` starts the subscription and its trials. Nothing says
which products there are to choose from.

Two sources decide it. The price book says what is sold and for how much: a product it does not
price is refused (BILLING_PRODUCT_NOT_OFFERED). The country's pack says what works there: plan
section 11 shows only products whose pack status is AVAILABLE or BETA. The two can differ. The
test book of Cameroon prices Payroll, which the Cameroon pack has UNAVAILABLE. A tenant may also
have a book of its own (custom plans), so what a business is offered is billing's to say, not the
country's.

## Decision

**A new route.** `GET /billing/offer` answers what the business may choose, priced from the book
it would be quoted on: the book its subscription is on, or, with none, the current book of its
tenant or its country (as `quote`). It needs `billing:view`, as the quote does. Use case
`core.billing.offer`, online only.

**What it holds.**

- The currency, the base fee and what the base includes.
- Each product it may choose, in catalog order, with its monthly price, what it includes, and its
  pack status, AVAILABLE or BETA.
- The bundles whose products are all among them, with their discount.
- The price of extras of each meter, the months charged for a year, and the trial's length in
  days.

**Which products.** A product is offered when the book prices it and the pack has it AVAILABLE or
BETA, and when what it requires can be had among the products offered: a product whose
requirement cannot be met, as Point of sale without Inventory, is left out. Requirements are those
of `@hk/contracts/product-manifest`.

**The trial** is the book's length. A business that has tried a product before gets no second
trial of it (ADR 0049): the offer says how long a trial is, not that this business will have one.

**Billing asks the pack through tenancy.** `BusinessProfiles` gains `productsOf(country)`: the
products a country's pack offers, with their status. Tenancy answers it from the pack, as it
answers `currenciesOf`.

## Consequences

- The screen needs no price of its own: it shows the offer and asks for a quote of the selection,
  so every number on it is the server's.
- Starting a subscription does not yet refuse a product the pack has UNAVAILABLE: only the book is
  checked. That is a change to a money path, with its own tests first, in its own PR.
- The marketing site's plan builder (row 4.5) will need the same for anyone, from the public book.
  It can reuse the pure function behind this route.
