# ADR 0082: A person's list of businesses

- **Status:** Accepted
- **Date:** 2026-12-11
- **Decided by:** Henson
- **Relates to:** ADR 0055 (onboarding), ADR 0067 (admission), ADR 0079 (three kinds of request),
  ADR 0081 (`/me`), plan row 3.11

## Context

After signing in, a person picks the business to work in. Identity's access service lists the
businesses a person is an active member of, but only as ids (tenant and business): it holds the
link, not the business. Tenancy holds the name, country, currency and status; identity holds
whether the person is the owner and their role.

A business still being set up opens to its owner only (ADR 0055): tenancy refuses anyone else
with `TENANCY_BUSINESS_IN_SETUP`. A person may already be a member of one, if the owner added them
before finishing.

## Decision

Henson decided on 2026-12-11.

**1. `GET /me/businesses`** answers `{ businesses: [...] }`, sorted by name. Each entry is what a
business switcher needs:

| Field                    | From     |                                                              |
| ------------------------ | -------- | ------------------------------------------------------------ |
| `businessId`, `tenantId` | identity | what the client sends in `X-Business-Id`                     |
| `name`                   | tenancy  |                                                              |
| `country`, `currency`    | tenancy  | ISO codes                                                    |
| `status`                 | tenancy  | `SETUP`, or `ACTIVE`: the owner of one in set-up finishes it |
| `isOwner`                | identity |                                                              |
| `roleKey`                | identity | `owner`, `cashier` …, or null for a role the business made   |

Rejected:

- **Adding each business's permissions and branches.** The list grows heavy and goes stale; the
  admission answer gives them on each request (ADR 0067).
- **Ids and names only.** The app would have to open each business to learn its status.

**2. A business still being set up is listed for its owner only.** Nobody else can enter it yet;
a member added during set-up sees it once it opens.

Rejected: listing it for everyone with a "being set up" flag, which leads a tap to a 403 unless
the app handles it.

**3. Onboarding answers it** (`listMyBusinesses`), as the service that already takes a person to
their businesses. For each business identity lists, it asks identity what the person is there and
tenancy for the business, as the owner or member would enter it. A business that refuses them
with `TENANCY_BUSINESS_IN_SETUP` or `IDENTITY_ACCESS_DENIED` (a membership ended a moment ago) is
left out; any other failure fails the request, rather than hide a business. Onboarding takes
identity through an interface of its own (`MemberAccess`), so it does not depend on identity.

## Consequences

- **Two small reads per business,** each in its own business's transaction. A person has a
  handful of businesses; a list of hundreds would want one query that joins them.
- **The list is as fresh as the request.** Nothing is cached.
