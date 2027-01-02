# ADR 0146: With no chart yet, the books check the products

- **Status:** Accepted
- **Date:** 2027-01-02
- **Decided by:** Henson, 2027-01-02, while writing the code of ADR 0145 (plan row 4.3, part d2b).
- **Decides:** what choosing products checks when the business has no chart yet.
- **Refines:** ADR 0145, which stays accepted. Its check applies once a chart exists.
- **Relates to:** ADR 0055 (onboarding, books and products in either order), ADR 0145.

## Context

ADR 0145 says choosing products asks the chart which roles of core and of those products no
active account holds, and refuses when any are missing. ADR 0055 lets an owner set up the books
and choose products in either order.

A business with no chart yet holds no role at all. Read literally, ADR 0145 would refuse every
choice of products made before the books, and the two decisions would contradict each other.

## Decision

Choosing products asks the chart only when the business has a chart. With no chart yet, the
products are chosen and the subscription started as before.

The gap ADR 0145 closes stays closed the other way round. An import is checked, when it is
previewed and when it is made, against the roles of core and of the products the business can
use. Once the products are chosen, those are theirs, so a chart made after them must hold their
roles or it is refused. A chart made from the country's template holds every role.

## Consequences

- Books and products still come in either order (ADR 0055).
- Either way, a business never has products whose roles its chart lacks.
- The web app sets up the books first, so a person moving in meets the check at the products
  step, as ADR 0145 describes.
- An integration test covers each order: an imported chart lacking Sales' accounts is refused at
  the products step, and products chosen first make an import preview ask for their roles.
