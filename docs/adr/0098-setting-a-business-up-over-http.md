# ADR 0098: Setting a business up over HTTP

- **Status:** Accepted
- **Date:** 2026-12-12
- **Decided by:** Henson asked for the next part of plan row 3.11, whose order is identity, then
  tenancy and onboarding. The saga itself is ADR 0055, decided before. The points marked _proposed_
  are defaults put forward in this PR, for Henson to confirm or change at review.
- **Relates to:** ADR 0055 (the onboarding saga), ADR 0079 (the gateway's three kinds of request),
  ADR 0082 (a person's businesses), ADR 0094 (an owner has a passkey or the authenticator app
  first), ADR 0066 (idempotency for handlers that open their own transactions).

## Context

The saga that takes a person from signing up to a business open and on trial has existed since ADR
0055, with no route to it: every test and the end-to-end stack made businesses by calling core's
code. Two questions came with the routes. Creating a business happens in no business. And the
services of tenancy, the ledger and billing ask whether the person acting is the owner and which
branches they work in, which the token the gateway mints does not say.

## Decision

- **Routes:**

  | Route                       | Token  | What                                              |
  | --------------------------- | ------ | ------------------------------------------------- |
  | `POST /me/businesses`       | person | Creates a business, with the person as its owner  |
  | `GET /onboarding`           | user   | What is done, and what is next                    |
  | `POST /onboarding/books`    | user   | Its chart of accounts and its first fiscal year   |
  | `POST /onboarding/products` | user   | Its products and billing cycle, and so its trials |

  `/onboarding` is a prefix of the `business` kind. The three writes take an `Idempotency-Key`.

- **Creating one is an account route.** There is no business to be admitted to yet. It is the one
  step that cannot tell it was asked for twice, so its key is what keeps a retry from making a
  second business. Its answer gives ids and progress, and no registration number, because answers
  are kept with their key.
- **The other steps name no permission.** None allows them: they are the owner's, whatever else
  someone may do, and the use case checks it.
- **Core asks identity who the member is now** _(proposed)_, with `access.authorize`, for every
  route that needs to know the owner or the branches. The token is not given more to carry. It
  costs one more read, and someone who stopped being a member since their token was made is refused.
  The services outside core cannot ask this way; what their tokens must say is decided with the
  first that needs it.
- **No step-up to create a business** _(proposed)_: it gives its maker nothing over anyone else,
  and its owner must already have a passkey or the authenticator app.
- **An imported chart is at most 90,000 characters** _(proposed)_, because a request to core is at
  most 100 kB. A chart of a few hundred accounts fits.
  The 100 kB are bytes, and an accented letter is two, so a file close to the limit may be refused
  (413) a little before it. The use case allows 2,000,000, so the limit
  can be raised for this one route if a real chart does not fit.

## Consequences

- A person can now go from signing up to an open business through the gateway alone, which the
  end-to-end test does.
- Two things the onboarding screens need come with later routes: what a country asks for (its legal
  forms and registration fields) with the routes of the business, and the price of a choice of
  products with billing's. The preview of an imported chart comes with the chart's.
- Warning an owner who reuses the registration number of another of their businesses (agreed
  2026-12-02) is not built here. It belongs with the onboarding screens, plan row 4.3.
- The gateway reads the prefixes from `@hk/contracts/core-api`, so it is deployed with core.
