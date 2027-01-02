# ADR 0145: A chart holds what its products post to

- **Status:** Accepted
- **Date:** 2027-01-02
- **Decided by:** Henson, 2027-01-02, for row 4.3: a business moving in may import its own chart
  at the starting point; choosing products checks that chart, and the products step asks for the
  accounts it lacks.
- **Decides:** when a chart is checked for the accounts a business's products post to, and how
  a screen learns which are missing.
- **Relates to:** ADR 0027 and ADR 0028 (the chart, system roles), ADR 0055 (onboarding),
  ADR 0142 (the owners' money), ADR 0144 (what a business is offered), plan row 4.3 (part d2).

## Context

Every posting names accounts by role ("ar.trade", "vat.output"), never by code. A country's pack
says which roles must be held: those of `core`, and those of each product. A chart made from the
country's template holds them all. A chart imported from a file holds what the file and its role
mapping give it.

An import is checked when it is made, against the roles core needs and those of the products the
business can use then. During onboarding the books come before the products, so at that point
only core's roles are checked. The products come last, and starting a subscription does not look
at the chart. A business could import a chart without a customers account, start Invoicing &
Sales, and fail on its first invoice. Starting money failed the same way (role_missing) for a
business whose chart was older than the roles it needed.

## Decision

**The chart answers which roles are missing.** `ChartOfAccountsService.missingRoles` takes a list
of products and answers the roles of `core` and of those products that no active account of the
business holds: core's first, then each product's in the order given, each in the pack's order,
once. With each role comes the account of the country's template that holds it, its code and
name, when there is one, so a screen can say what kind of account is meant. It needs
`accounts:view`. It reads only.

`ChartProfile` gains `productRoles`: the pack's roles by owner (`core` and each product), whatever
the business has turned on.

**Choosing products checks the chart.** `POST /onboarding/products` asks the chart for the roles
of the products chosen before it starts the subscription. When any is missing it refuses with
`ONBOARDING_CHART_ROLES_MISSING` (422), with the count and the first role, and starts nothing. A
business that already has a subscription keeps it, as before, and the chart is not asked.

**A screen can ask first.** `GET /accounts/roles/missing?products=…` answers the same list over
HTTP, for the products step to ask for the accounts before it sends the choice. The person names
an account for each role with `PUT /accounts/roles/:role`, which exists.

**Tests first.** Starting a subscription is a money path: the failure-path tests merge before the
code, in their own PR.

## Consequences

- A chart made from the template never misses a role, so the check costs a business on the
  country's chart one read.
- Turning a product on later (row 4.6, settings) needs the same check. It can call the same
  method.
- An imported chart still cannot hold a role the pack does not know: assigning one is refused
  (ACCOUNTS_ROLE_UNKNOWN), as before.
