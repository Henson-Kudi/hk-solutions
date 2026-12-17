# ADR 0109: The catalog's groundwork over HTTP

- **Status:** Accepted
- **Date:** 2026-12-17
- **Decided by:** Henson: the catalog's routes come in two PRs, its groundwork first and its
  items second; DELETE is offered, for what nothing ever used; an item is looked up by a code in
  the query, not the path (for the second PR).
- **Relates to:** ADR 0036 (units, categories), ADR 0037 (brands, attributes), ADR 0038 (items),
  ADR 0039 (variants and kits), ADR 0107 (contacts over HTTP)

## Context

The catalog was built and tested (ADRs 0036 to 0039): its rules, its PostgreSQL tables and their
conformance suite. Core was not put together with it, and no route gave it. Onboarding (row 4.3)
and every product that sells or buys goods need it over HTTP.

## Decision

- **Two PRs.** This one gives the groundwork: units of measure, categories, brands and their
  models, attributes and their values, and the links between attributes and categories. The
  next gives items, their packagings, variants and kits, and the lookup by code.
- **Routes**, under `/catalog`, a prefix of the `business` kind. Every business has a catalog: no
  product is asked for.

  | Route                                                     | Does                                                   |
  | --------------------------------------------------------- | ------------------------------------------------------ |
  | `GET`, `POST /catalog/units`                              | the system units then the business's; adds one         |
  | `PATCH`, `DELETE /catalog/units/:unitId`                  | changes one; deletes one nothing used                  |
  | `GET`, `POST /catalog/categories`                         | every category, flat, by name; adds one                |
  | `PATCH`, `DELETE /catalog/categories/:categoryId`         | its name or description; deletes one                   |
  | `POST /catalog/categories/:categoryId/move`               | under another, or to the top                           |
  | `PUT`, `DELETE /catalog/categories/:c/attributes/:a`      | links an attribute to a category, or unlinks it        |
  | `GET`, `POST /catalog/brands`                             | brands with their models; adds one                     |
  | `PATCH`, `DELETE /catalog/brands/:brandId`                | changes one; deletes one with its models               |
  | `POST /catalog/brands/:brandId/models`                    | adds a model                                           |
  | `PATCH`, `DELETE /catalog/models/:modelId`                | renames one; deletes one                               |
  | `GET`, `POST /catalog/attributes`                         | attributes with their values and links; adds one       |
  | `PUT /catalog/attributes/order`                           | puts every attribute in the order given                |
  | `POST /catalog/attributes/seed`                           | those that fit what the business sells, if it has none |
  | `PATCH`, `DELETE /catalog/attributes/:attributeId`        | changes one; deletes one with its values               |
  | `POST /catalog/attributes/:attributeId/values`            | adds a value                                           |
  | `PUT /catalog/attributes/:attributeId/values/order`       | puts every value in the order given                    |
  | `PATCH`, `DELETE /catalog/values/:valueId`                | changes one; deletes one                               |
  | `POST …/archive`, `POST …/restore` under each entry above | archives it, or brings it back                         |

- **Permissions** are those the catalog already checks: `catalog:view` to read, and
  `catalog:configure` for every change here. The routes declare them, so the token is checked
  before the membership is; the use cases check the membership again.
- **Made once.** A new entry carries an id the app made: the same request again gives what it
  made, and another one under the same id is refused (409). Every change carries an idempotency
  key, as every write does.
- **From the version seen.** A change carries the `version` the person saw; one made since is not
  overwritten (409, `CATALOG_CHANGED_MEANWHILE`). Archiving and restoring take none: doing
  either twice leaves the entry as once.
- **DELETE** removes only what nothing ever used, and a category with no sub-categories; anything
  else is refused (409) and may be archived instead. A typing mistake does not stay in the catalog
  for good.
- **Rules broken are 422.** A category put under itself, or an order that leaves out an
  attribute: the request was well formed and the catalog refused it.
- **No step-up.** Nothing here moves money or changes who may do what.
- **What lies outside the catalog** answers that nothing uses its parts: sales, purchases and
  stock do not exist yet. The catalog checks its own items, variants and kits itself. Each answers
  here when it comes.
- **Audit.** Every change goes into the business's audit trail (ADR 0013), naming what changed.

## Consequences

- Onboarding and the web app can set up a business's catalog; items wait for the next PR.
- The item rules (the business's currency and the pack's tax codes) are not wired yet: they come
  with the item routes, with the choice of the tax code proposed to a business not liable for VAT.
- No migration: the catalog's tables were already in core's schema.
- A system unit is never changed: its id is not a UUID, so its routes answer 400.
