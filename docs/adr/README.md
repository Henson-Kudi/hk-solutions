# Architecture decision records

An ADR records one decision that shapes the code: what was decided, why, and what it costs. Read
these before proposing a change to how the repo is structured.

| ADR                                                                         | Title                                                                           | Status                             |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------- |
| [0001](./0001-architecture-baseline.md)                                     | Architecture baseline                                                           | Accepted                           |
| [0002](./0002-hermes-compatible-test-target.md)                             | What "Hermes-compatible test target" means                                      | Accepted                           |
| [0003](./0003-platform-kernel-libraries.md)                                 | Platform kernel libraries, and what NestJS 12 being ESM-only means              | Partly superseded by 0008          |
| [0004](./0004-tenant-isolation-in-postgres.md)                              | How tenant isolation is enforced in PostgreSQL                                  | Accepted                           |
| [0005](./0005-idempotency-outbox-inbox.md)                                  | Idempotency, outbox and inbox                                                   | Partly superseded by 0066 and 0089 |
| [0006](./0006-idempotency-over-http.md)                                     | Idempotency over HTTP, route coverage and key cleanup                           | Partly superseded by 0066          |
| [0007](./0007-internal-auth-tokens.md)                                      | Internal authentication tokens                                                  | Accepted                           |
| [0008](./0008-redaction-and-test-support.md)                                | Redaction, and how test support is split                                        | Accepted                           |
| [0009](./0009-contracts.md)                                                 | Contracts: products, permissions, events and sync                               | Accepted                           |
| [0010](./0010-country-pack-kernel.md)                                       | The country pack kernel                                                         | Accepted                           |
| [0011](./0011-cameroon-pack-and-system-roles.md)                            | The Cameroon pack, and a shared list of system roles                            | Accepted                           |
| [0012](./0012-uae-pack-reverse-charge-and-shared-posting-rules.md)          | The UAE pack, reverse charge, and shared posting rules                          | Accepted                           |
| [0013](./0013-audit-hash-chain.md)                                          | The audit hash chain, and how core libs are laid out                            | Accepted                           |
| [0014](./0014-file-storage.md)                                              | File storage                                                                    | Accepted                           |
| [0015](./0015-comms-ports.md)                                               | Messaging ports for email, SMS and WhatsApp                                     | Accepted                           |
| [0016](./0016-identity-accounts.md)                                         | Identity accounts, one-time codes and passwords                                 | Accepted                           |
| [0017](./0017-identity-sessions.md)                                         | Sessions, token rotation and password lockout                                   | Accepted                           |
| [0018](./0018-identity-passkeys.md)                                         | Passkeys                                                                        | Accepted                           |
| [0019](./0019-phone-number-validation.md)                                   | Phone numbers are checked against their country's numbering                     | Accepted                           |
| [0020](./0020-identity-access.md)                                           | Access: roles, memberships and choosing a business                              | Accepted                           |
| [0021](./0021-identity-invites.md)                                          | Invites                                                                         | Accepted                           |
| [0022](./0022-identity-approval-pin.md)                                     | The approval PIN and step-up on a shared device                                 | Partly superseded by 0086          |
| [0023](./0023-account-audit-trail.md)                                       | An audit trail for accounts                                                     | Accepted                           |
| [0024](./0024-tenancy-accounts-and-businesses.md)                           | Tenancy: accounts and businesses                                                | Accepted                           |
| [0025](./0025-tenancy-branches-and-warehouses.md)                           | Tenancy: branches and the register of warehouses                                | Accepted                           |
| [0026](./0026-tenancy-settings.md)                                          | Tenancy: settings with branch overrides                                         | Accepted                           |
| [0027](./0027-chart-of-accounts-rules.md)                                   | The rules of a chart of accounts                                                | Accepted                           |
| [0028](./0028-chart-of-accounts-use-cases-and-storage.md)                   | The chart of accounts: use cases and storage                                    | Accepted                           |
| [0029](./0029-ledger-rules.md)                                              | The rules of the ledger                                                         | Partly superseded by 0053          |
| [0030](./0030-ledger-use-cases-and-storage.md)                              | The ledger: use cases and storage                                               | Accepted                           |
| [0031](./0031-ledger-reclass-and-revaluation.md)                            | The ledger: moving a balance, and revaluing foreign money                       | Partly superseded by 0118          |
| [0032](./0032-core-reports.md)                                              | The core reports                                                                | Accepted                           |
| [0033](./0033-contacts-and-auxiliary-accounts.md)                           | Contacts, and the auxiliary accounts of customers and suppliers                 | Partly superseded by 0035          |
| [0034](./0034-third-party-accounts-in-the-ledger.md)                        | Customers' and suppliers' accounts in the ledger                                | Accepted                           |
| [0035](./0035-opening-balances.md)                                          | Opening balances                                                                | Partly superseded by 0058          |
| [0036](./0036-catalog-units-and-categories.md)                              | The catalog: units of measure and categories                                    | Accepted                           |
| [0037](./0037-catalog-brands-and-attributes.md)                             | The catalog: brands, models and attributes                                      | Accepted                           |
| [0038](./0038-catalog-items.md)                                             | The catalog: items, codes, prices and packagings                                | Accepted                           |
| [0039](./0039-catalog-variants-and-kits.md)                                 | The catalog: variants and kits                                                  | Accepted                           |
| [0040](./0040-document-numbering.md)                                        | Document numbering                                                              | Accepted                           |
| [0041](./0041-document-layouts.md)                                          | Document layouts                                                                | Accepted                           |
| [0042](./0042-document-share-links.md)                                      | Sharing documents by link                                                       | Accepted                           |
| [0043](./0043-document-pdfs.md)                                             | Documents as PDFs, through Gotenberg                                            | Accepted                           |
| [0044](./0044-sending-documents.md)                                         | Sending documents to customers                                                  | Accepted                           |
| [0045](./0045-entitlements.md)                                              | Entitlements                                                                    | Accepted                           |
| [0046](./0046-pricing.md)                                                   | Pricing: price books, quotes and the days left of a period                      | Accepted                           |
| [0047](./0047-subscriptions.md)                                             | Subscriptions: periods, renewals and changes                                    | Accepted                           |
| [0048](./0048-charges-and-credit.md)                                        | Charges, payments and credit                                                    | Accepted                           |
| [0049](./0049-billing-price-books-and-starting.md)                          | Billing's use cases: price books, quotes and starting a subscription            | Accepted                           |
| [0050](./0050-billing-charges-and-payments.md)                              | Billing's use cases: a charge for a period, and what a payment does             | Accepted                           |
| [0051](./0051-billing-changing-a-subscription.md)                           | Billing's use cases: changing a subscription                                    | Partly superseded by 0102          |
| [0052](./0052-billing-on-postgresql.md)                                     | Billing on PostgreSQL                                                           | Accepted                           |
| [0053](./0053-fiscal-years-opened-by-postings.md)                           | Fiscal years are opened by the postings that need them                          | Accepted                           |
| [0054](./0054-a-business-has-a-time-zone.md)                                | A business has a time zone                                                      | Accepted                           |
| [0055](./0055-onboarding-saga.md)                                           | Onboarding: from a person who signed up to a business on trial                  | Accepted                           |
| [0056](./0056-entitlements-inside-another-services-unit-of-work.md)         | Entitlements can be asked from inside another service's unit of work            | Accepted                           |
| [0057](./0057-how-the-services-of-core-answer-one-another.md)               | How the services of core answer one another                                     | Partly superseded by 0059          |
| [0058](./0058-a-businesss-opening-balances.md)                              | A business's opening balances                                                   | Accepted                           |
| [0059](./0059-the-ledgers-today-is-each-businesss-own.md)                   | The ledger's today is each business's own                                       | Accepted                           |
| [0060](./0060-what-billing-counts.md)                                       | What billing counts                                                             | Accepted                           |
| [0061](./0061-how-migrations-are-run.md)                                    | How migrations are run                                                          | Accepted                           |
| [0062](./0062-cores-schema-is-one-history.md)                               | Core's schema is one history, kept in one lib                                   | Accepted                           |
| [0063](./0063-how-a-server-app-is-built-and-put-in-an-image.md)             | How a server app is built and put in an image, and the migrator                 | Partly superseded by 0065          |
| [0064](./0064-core-is-put-together-in-one-lib.md)                           | Core is put together in one lib                                                 | Accepted                           |
| [0065](./0065-the-frame-of-a-server.md)                                     | The frame of a server, and injecting by token                                   | Accepted                           |
| [0066](./0066-idempotency-for-a-handler-that-opens-its-own-transactions.md) | Idempotency for a handler that opens its own transactions                       | Accepted                           |
| [0067](./0067-what-the-gateway-asks-core.md)                                | What the gateway asks core                                                      | Partly superseded by 0068          |
| [0068](./0068-admission-checks-the-branch.md)                               | Admission checks the branch a request names                                     | Accepted                           |
| [0069](./0069-the-gateway-and-its-routes.md)                                | The gateway, and which URL goes where                                           | Accepted                           |
| [0070](./0070-letting-a-request-through-the-gateway.md)                     | Letting a request through the gateway                                           | Partly superseded by 0079, 0131    |
| [0071](./0071-rate-limits-and-the-address-of-a-request.md)                  | Rate limits, and the address a request came from                                | Accepted                           |
| [0072](./0072-the-core-worker-and-its-outbox-relay.md)                      | The core worker, and its outbox relay                                           | Accepted                           |
| [0073](./0073-clearing-what-can-no-longer-be-used.md)                       | Clearing what can no longer be used                                             | Accepted                           |
| [0074](./0074-clearing-up-after-files.md)                                   | Clearing up after files                                                         | Accepted                           |
| [0075](./0075-checking-the-audit-chains.md)                                 | Checking the audit chains, and keeping their heads write-once                   | Accepted                           |
| [0076](./0076-third-party-providers.md)                                     | Third-party providers: our ports, HTTP adapters, and simulators                 | Accepted                           |
| [0077](./0077-renewals.md)                                                  | Renewals: the scheduler, its notes, and a charge changed only while open        | Accepted                           |
| [0078](./0078-outbox-and-inbox-retention.md)                                | How long the outbox and the inbox keep their rows                               | Accepted                           |
| [0079](./0079-three-kinds-of-request.md)                                    | Three kinds of request: public, account and business                            | Accepted                           |
| [0080](./0080-signing-up-and-signing-in-over-http.md)                       | Signing up and signing in over HTTP                                             | Accepted                           |
| [0081](./0081-a-persons-own-account-over-http.md)                           | A person's own account over HTTP                                                | Partly superseded by 0088          |
| [0082](./0082-a-persons-businesses.md)                                      | A person's list of businesses                                                   | Accepted                           |
| [0083](./0083-email-over-smtp-and-mailpit.md)                               | Email over SMTP, and Mailpit locally                                            | Accepted                           |
| [0084](./0084-invites-over-http.md)                                         | Invites over HTTP                                                               | Accepted                           |
| [0085](./0085-passkeys-over-http.md)                                        | Passkeys over HTTP, off until a domain is set                                   | Accepted                           |
| [0086](./0086-step-up-for-sensitive-actions.md)                             | Step-up for sensitive actions                                                   | Partly superseded by 0089          |
| [0087](./0087-authenticator-app-and-account-recovery.md)                    | The authenticator app, and getting an account back                              | Partly superseded by 0088, 0094    |
| [0088](./0088-two-step-sign-in-and-the-password-as-a-step-up-action.md)     | Signing in in two steps, and the password as a step-up action                   | Accepted                           |
| [0089](./0089-keyed-request-fingerprints.md)                                | Keyed request fingerprints                                                      | Accepted                           |
| [0090](./0090-tier-2-recovery.md)                                           | Tier 2 recovery, as built                                                       | Accepted                           |
| [0091](./0091-tier-2-recovery-over-http.md)                                 | Tier 2 recovery over HTTP                                                       | Accepted                           |
| [0092](./0092-identifier-change.md)                                         | Adding or changing a phone number or email                                      | Accepted                           |
| [0093](./0093-identifier-change-over-http.md)                               | Adding or changing a phone number or email over HTTP                            | Accepted                           |
| [0094](./0094-strong-factor-required.md)                                    | A passkey or the authenticator, required of owners and marked roles             | Accepted                           |
| [0095](./0095-setup-only-sessions-over-http.md)                             | Setup-only sessions over HTTP, and the security step of onboarding              | Accepted                           |
| [0096](./0096-role-routes.md)                                               | The roles of a business over HTTP, and the first step-up in a business          | Accepted                           |
| [0097](./0097-member-routes.md)                                             | The members of a business over HTTP, and nobody gives branches they do not have | Accepted                           |
| [0098](./0098-setting-a-business-up-over-http.md)                           | Setting a business up over HTTP                                                 | Accepted                           |
| [0099](./0099-a-business-over-http.md)                                      | A business over HTTP, with a step-up for its legal details                      | Accepted                           |
| [0100](./0100-branches-and-warehouses-over-http.md)                         | Branches and warehouses over HTTP                                               | Accepted                           |
| [0101](./0101-what-a-business-has-and-pays-over-http.md)                    | What a business has and pays, over HTTP                                         | Accepted                           |
| [0102](./0102-paying-early-and-changes-that-meet.md)                        | Paying early, and changes to a subscription that meet                           | Accepted                           |
| [0103](./0103-changing-a-subscription-over-http.md)                         | Changing a subscription over HTTP                                               | Accepted                           |
| [0104](./0104-chart-of-accounts-over-http.md)                               | The chart of accounts over HTTP                                                 | Accepted                           |
| [0105](./0105-the-books-over-http.md)                                       | The books over HTTP                                                             | Partly superseded by 0119          |
| [0106](./0106-the-reports-over-http.md)                                     | The reports over HTTP, and a list of journals                                   | Accepted                           |
| [0107](./0107-contacts-over-http.md)                                        | Contacts over HTTP, and their collective accounts in the books                  | Accepted                           |
| [0108](./0108-reading-the-audit-trails.md)                                  | Reading the audit trails over HTTP                                              | Accepted                           |
| [0109](./0109-catalog-groundwork-over-http.md)                              | The catalog's groundwork over HTTP                                              | Accepted                           |
| [0110](./0110-catalog-items-over-http.md)                                   | The catalog's items over HTTP                                                   | Accepted                           |
| [0111](./0111-document-numbering-and-style-over-http.md)                    | Document numbering and style over HTTP                                          | Accepted                           |
| [0112](./0112-files-over-http.md)                                           | Files over HTTP                                                                 | Accepted                           |
| [0113](./0113-core-announces-each-journal.md)                               | Core announces each journal it posts                                            | Accepted                           |
| [0114](./0114-business-and-contact-details.md)                              | Business, branch and contact details, and how an address is written             | Accepted                           |
| [0115](./0115-business-and-branch-details-over-http.md)                     | Business and branch details over HTTP                                           | Accepted                           |
| [0116](./0116-contact-country-address-and-attention.md)                     | A contact's country, address and attention line                                 | Accepted                           |
| [0117](./0117-company-stamp-and-seller-block.md)                            | The company stamp, and the seller block from what is stored                     | Accepted                           |
| [0118](./0118-revaluation-by-the-countrys-rules.md)                         | Revaluing foreign money by the country's rules, and reversing what is owed      | Accepted                           |
| [0119](./0119-revaluing-over-http.md)                                       | Revaluing foreign money over HTTP                                               | Accepted                           |
| [0120](./0120-hk-staff-accounts.md)                                         | HK's staff accounts                                                             | Accepted                           |
| [0121](./0121-admin-gateway.md)                                             | The admin gateway                                                               | Accepted                           |
| [0122](./0122-staff-routes.md)                                              | The routes of HK's staff accounts                                               | Accepted                           |
| [0123](./0123-idempotency-keys-of-the-caller.md)                            | Idempotency keys belong to their caller outside a business                      | Accepted                           |
| [0124](./0124-staff-keys-inside-a-business.md)                              | A staff member's keys stay theirs inside a business                             | Accepted                           |
| [0125](./0125-staff-actions-in-both-trails.md)                              | A staff action on a business, in both trails at once                            | Accepted                           |
| [0126](./0126-staff-billing-and-entitlement-routes.md)                      | The billing and entitlement routes of HK's staff                                | Accepted                           |
| [0127](./0127-hk-tax-standing-per-country.md)                               | HK's own standing for tax, country by country                                   | Accepted                           |
| [0128](./0128-tax-on-hk-charges.md)                                         | The tax on HK's charges                                                         | Accepted                           |
| [0129](./0129-client-ui-stack-and-i18n.md)                                  | The client UI stack, and how the clients speak each language                    | Accepted                           |
| [0130](./0130-client-forms.md)                                              | Client forms with React Hook Form and Zod                                       | Accepted                           |
| [0131](./0131-web-refresh-token-cookie.md)                                  | The web client's refresh token, in a cookie the gateway sets                    | Accepted                           |
| [0132](./0132-client-session.md)                                            | The client's session, shared by the tabs of a browser                           | Partly superseded by 0138          |
| [0133](./0133-verifying-a-sign-up-signs-in.md)                              | Verifying a sign-up's last code signs the person in                             | Accepted                           |
| [0134](./0134-password-rule-in-the-contracts.md)                            | The password rule lives in the contracts                                        | Accepted                           |
| [0135](./0135-what-a-person-may-do-in-a-business.md)                        | An app asks what a person may do in a business                                  | Accepted                           |
| [0136](./0136-how-the-clients-talk-to-the-services.md)                      | How the clients talk to the services                                            | Accepted                           |
| [0137](./0137-the-web-apps-shell.md)                                        | The web app’s shell                                                             | Accepted                           |
| [0138](./0138-how-a-session-ends.md)                                        | How a client’s session ends                                                     | Accepted                           |
| [0139](./0139-registration-details-at-onboarding.md)                        | Registration details at onboarding                                              | Accepted                           |
| [0140](./0140-what-home-is-arranged-around.md)                              | What a person’s Home is arranged around                                         | Accepted                           |
| [0141](./0141-registration-numbers-across-accounts.md)                      | Registration numbers held in several accounts, for staff                        | Accepted                           |
| [0142](./0142-starting-money.md)                                            | A new business’s starting money                                                 | Accepted                           |
| [0143](./0143-first-costs-per-country.md)                                   | The first costs a country's pack offers                                         | Accepted                           |
| [0144](./0144-what-a-business-is-offered.md)                                | What a business is offered                                                      | Accepted                           |
| [0145](./0145-a-chart-holds-what-its-products-post-to.md)                   | A chart holds what its products post to                                         | Accepted                           |
| [0146](./0146-no-chart-yet-the-books-check-the-products.md)                 | With no chart yet, the books check the products                                 | Accepted                           |

## Adding one

- Add an ADR when a PR changes or adds to a decision in an existing ADR, or makes a choice that a
  future contributor would otherwise have to guess the reason for (a new framework, a new
  cross-service pattern, a new rule in `CLAUDE.md`).
- Name it `NNNN-short-title.md` with the next free number, and add a row to the table above.
- Use the same headings as 0001: Context, Decision, Consequences.
- An accepted ADR is not edited, apart from typos. To change a decision, write a new ADR that names
  what it supersedes, for example "supersedes 0001 D25", and set the old ADR's status to
  "Partly superseded by NNNN".
- The ADR ships in the same PR as the change it describes.
