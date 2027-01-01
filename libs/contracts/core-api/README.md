# @hk/contracts/core-api

What other services ask core over HTTP, written once for both sides: the routes, the scopes, and
the shape of each request and answer (zod). Core's routes validate with it; a caller's client is
built from it.

It runs everywhere, like every contracts lib: no Node, no framework.

## What the gateway asks (ADR 0067)

| Question                     | Route                                  | Scope                            |
| ---------------------------- | -------------------------------------- | -------------------------------- |
| Whose session is this?       | `POST /internal/sessions/authenticate` | `identity.sessions:authenticate` |
| May this request go through? | `POST /internal/admissions`            | `core.admissions:check`          |

```ts
import { CORE_GATEWAY_ROUTES, CORE_SERVICE, GATEWAY_SCOPES, admission, admissionRequest } from '@hk/contracts/core-api';
```

- **`authenticateSessionRequest` → `authenticatedSession`**: for a request that names no business.
  401 `IDENTITY_SESSION_INVALID` when the token is not a live session.
- **`admissionRequest` → `admission`**: for a request in a business. One call asks, in order: is
  the session live (401), is the person a member allowed in that branch (403), is the business
  open to them (403), is the branch an open branch of it (404, ADR 0068), does the business have
  the product (402). The answer is what the gateway
  puts in the token it mints.

Both are for the gateway's service token only. A person's token is refused.

## Signing up and signing in (ADR 0080)

`CORE_AUTH_ROUTES` lists core's routes under `/auth`, which need no session: the gateway
forwards them with its own token, scope `core.public:forward` (`GATEWAY_FORWARD_SCOPE`). Each
has its request and answer here (`signUpRequest`, `sessionTokens` …). `WAIT_REFUSALS` are the
refusals answered 429 with a `Retry-After` header.

## A person's own account (ADR 0081)

`CORE_ME_ROUTES` lists core's routes under `/me`, which need a session and no business: the
gateway forwards them with a person token. Their requests and answers are here too
(`mySessions`, `myBusinesses`, `changePasswordRequest` …).

`CORE_PUBLIC_ROUTES` lists the prefixes of core the gateway routes, each with its kind (ADR 0079).

## Adding to it

Add what a service asks core here, with its scope, before the route. A request is a
`z.strictObject`: a field the contract does not have is refused, not ignored.

## Invites (ADR 0084)

`CORE_INVITE_ROUTES` lists core's routes under `/invites`, which need a business: a member who
may invite (`members:invite`) invites, resends and cancels, and one who may look
(`members:view`) lists the waiting ones. Each write needs an `Idempotency-Key`: it sends a
message. Two more routes go with them:

- `POST /auth/invite` (`CORE_AUTH_ROUTES.previewInvite`): what a link offers, before signing in.
- `POST /me/invites/accept` (`CORE_ME_ROUTES.acceptInvite`): the person takes it up.

The link carries its secret token after `#`. A client reads it there and sends it in a body
(`inviteTokenRequest`), never in an address.

## Roles (ADR 0096)

`CORE_ROLE_ROUTES` lists core's routes under `/roles`, which need a business. A member with
`roles:view` lists the roles (`businessRoles`); one with `roles:manage` makes, changes and deletes
them. Each write needs an `Idempotency-Key`. `PATCH /roles/:roleId` also needs a step-up, the
action `core.roles.update`, started with the `businessId`: it changes at once what everyone who
holds the role may do.

## Members (ADR 0097)

`CORE_MEMBER_ROUTES` lists core's routes under `/members`, which need a business. A member with
`members:view` lists them (`businessMembers`); `members:update` changes a role or branches, suspends
and reinstates; `members:remove` removes. Each write needs an `Idempotency-Key`. Changing a role and
removing need a step-up too (`core.members.change_role`, `core.members.remove`), started with the
`businessId`. A new role, a suspension and a removal sign the person out everywhere.

## Setting a business up (ADR 0098)

A person creates a business with `POST /me/businesses` (`startBusinessRequest`), then its owner sets
it up under `/onboarding` (`CORE_ONBOARDING_ROUTES`): the books, the products, and `GET /onboarding`
for what is next. Each write needs an `Idempotency-Key`. A step asked for again does what is missing
and keeps what is there.

## A business (ADR 0099)

`GET /business` shows the business to any member, without its ID numbers for one who may not change
it. `PATCH /business` changes its everyday details. `PATCH /business/legal-details` changes its
legal name, legal form and registration, after a step-up (`core.business.change_legal_details`).
`GET /countries` says what each country asks for, before there is a business.

`GET /business/access` (`myAccess`, ADR 0135) tells any member what they may do there, from their
membership as it stands: owner or not, the built-in role, the permissions, and the branches (null
for every branch). An app hides what the person cannot use; every route still checks for itself.

## Branches and warehouses (ADR 0100)

`/branches` (`CORE_BRANCH_ROUTES`) and `/warehouses` (`CORE_WAREHOUSE_ROUTES`): list, open, rename,
archive and restore. A list gives the open ones of the branches the person may work in;
`?includeArchived=true` adds the closed ones, and `?branchId=` keeps one branch's warehouses. Each
write needs an `Idempotency-Key`.

## Products and billing (ADR 0101)

`GET /entitlements` says where each product of the business stands, to any member. `GET /billing`
shows its subscription, what it owes and its credit, and `GET /billing/quote?products=sales&cycle=monthly`
what a choice would cost; both need `billing:view`. Amounts are decimal strings.

The routes that change the subscription (ADR 0103) need `billing:manage` and an `Idempotency-Key`,
and answer `billingChangeView`: products added or dropped, monthly or yearly, resumed, or cancelled
after a step-up (`core.billing.cancel_subscription`). `POST /billing/charges` gives the charge to
pay. A 409 `BILLING_CHANGED_MEANWHILE` means something else changed first: load it and ask again.

## The chart of accounts (ADR 0104)

`GET /accounts` gives the chart by code (`accounts:view`). Accounts are added, changed with the
`version` that was read, archived, restored, or deleted when never used. The first account beneath
one in use must say `takesOverParent: true`: the balance and the role move to it. Someone limited to
branches adds `?branchId=`, one of theirs. `POST /accounts/import/preview` says what a CSV file
still needs before `POST /onboarding/books` makes a chart of it.

## The books (ADR 0105)

Under `/ledger`: journals entered by hand and reversed, fiscal years, periods, opening balances, and
the events that could not be posted. Amounts are decimal strings. A period is soft-closed, opened and
closed by a route each; a closed one is reopened with a step-up (`core.periods.reopen`) and by no
other route. A 409 says that the books do not allow it now: a closed period, a journal already
reversed, opening balances that are no longer the ones that were read.

## Reports, and the list of journals (ADR 0106)

Under `/ledger/reports`: trial balance, profit and loss, balance sheet, general ledger and account
statement, for the business or for one `branchId`. The first three are over whole periods; the last
two give every line between any two days, up to a year. `GET /ledger/journals` lists journals, the
latest first; `next` of a page is `after` of the one that follows.

## Contacts (ADR 0107)

Under `/contacts`: customers, suppliers and employees, any of them together. A contact is added
under an id the app makes, so that sending it twice adds one; an edit sends only the fields it
changes, with the time it was made (`occurredAt`), and each field keeps its latest edit. Without
`contacts:kyc` a contact comes without its identity document, and `kycHidden` says so. Looking for
duplicates is a POST, never a refusal. The list's `next` is the `after` of the following page.

## The audit trails (ADR 0108)

`GET /audit-events` gives the business's trail to its owner and to those with `audit:view`, but
not to someone limited to some branches; `GET /me/audit-events` gives the signed-in person their
own. Oldest first, or newest first with `order=desc`; `next` is sent back as `after` for the first,
as `before` for the second. Each event carries everything its hash covers, so the chain can be
checked by whoever reads it.

## The catalog (ADR 0109)

Under `/catalog`: units (the system ones, then the business's), categories (flat, by name; the app
builds the tree), brands with their models, and attributes with their values and the categories
they are linked to. Reading needs `catalog:view`, every change `catalog:configure`. A new entry
carries the app's id; a change carries the `version` seen (409 when it has moved on); `DELETE`
removes only what nothing used (409 otherwise: archive it). A rule broken is 422.

Items (ADR 0110): goods, services and kits (a kit's parts and goods' packagings are sent with the
item), listed by name 50 a page with `next`, and found by what a till scans:
`GET /catalog/items/lookup?code=` answers the item and the packaging or variant the code was.
Prices are decimal strings with no more decimals than the business's currency has. A new item is
proposed the pack's tax code for the business: one that charges VAT if it is liable, one that does
not otherwise. Variants are previewed (a POST that changes nothing), then generated once.

## Documents (ADR 0111)

Under `/documents`: `GET /documents/series` gives the series the business set and the default of
each document type; `PUT /documents/series/:documentType` sets one, business-wide (`branchId`
null) or for a branch. `GET` and `PUT /documents/style` read and save the whole style (version 0 is
HK's default). Reading needs `documents:view`, a change `documents:configure`; a change carries the
`version` seen (409 when it has moved on). `GET /documents/style/preview?type=invoice|receipt`
answers a sample stamped SAMPLE, as HTML, or as a PDF with `format=pdf` (503 when the PDF service
is not there: try later). `GET /documents/style/logo` answers the logo's bytes (ADR 0112).

## Files (ADR 0112)

`POST /files?purpose=image|attachment&name=` stores the request body, the file's bytes, with its
type in `Content-Type`: not a form. Its type is decided from its bytes (415 when they are not, or
the type is not taken); past the purpose's limit, 413. Not idempotent: a retry stores another copy.
`GET /files/:fileId` says what a file is, to the person who uploaded it only. The bytes are read
through what owns the file: `GET /documents/style/logo`, and
`GET /contacts/:contactId/kyc/files/:fileId` with `contacts:kyc`. 503 when core has no object store.

## Passkeys (ADR 0085)

A passkey is added in two steps under `/me`, as the person: `POST /me/passkeys/registration-options`
gives `passkeyCeremony`, whose `options` go to `navigator.credentials.create()`; the device's
answer goes back to `POST /me/passkeys` (`addPasskeyRequest`) with the `challengeId`. `GET`,
`PATCH` and `DELETE` on `/me/passkeys` list, rename and remove them (`passkeySummary`, no key
material).

Signing in is two steps under `/auth`: `POST /auth/sign-in/passkey-options` names no account, and
`POST /auth/sign-in/passkey` (`signInWithPasskeyRequest`) returns `sessionTokens`.

A deployment that has not set a domain for passkeys answers every one of these routes with 404
and the code `PASSKEYS_OFF` (`IDENTITY_PASSKEYS_OFF`): a client hides its passkey buttons.
