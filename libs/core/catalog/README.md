# core/catalog

What a business sells and buys, and how it is organised (plan row 3.8). Decisions and their
reasons: `docs/adr/0036`.

This first part holds units of measure and categories. Brands, models, attributes, items,
packagings, variants, bundles and the serial flag follow.

## What is here

| Lib           | What                                                                   |
| ------------- | ---------------------------------------------------------------------- |
| `domain`      | The rules, as pure functions: `units.ts`, `categories.ts`, `fields.ts` |
| `application` | The use cases (`createCatalog`), ports, in-memory storage, conformance |
| `infra-pg`    | `catalog_units` and `catalog_categories`, and `PgCatalogRepository`    |

## Units

- **System units** (`SYSTEM_UNITS`, ids `system:<key>`) are the same everywhere, named in English
  and French, and never stored or changed.
- **A business's own units:** a name unique in the business (archived units and system unit names
  included), an optional abbreviation, what they measure, and whether they take decimals.
- **No conversions:** how many pieces a carton holds is set on each item.

## Categories

- **A tree of any depth**; items may sit in any category.
- **No loops:** a category never sits under itself or one of its own sub-categories.
- **Names are unique under one parent.**
- **Archived** once its sub-categories are; **deleted** only if nothing ever used it and it has no
  sub-categories.

## Using it

- Lists (`listUnits`, `listCategories`) work offline. Every change needs the server and
  `catalog:configure`.
- A change passes the `version` the person saw.
- Every storage passes `catalogRepositoryConformance`, and gives `CATALOG_PARITY_TRANSCRIPT` when
  it runs `runCatalogParityScenario`.

## Tests ported from BizTrack

Each test that ports a BizTrack case names the BizTrack test it comes from (`unit-rules.test.ts`,
`units.test.ts`, `unit-of-measures.service.spec.ts`, `catalog-rules.test.ts`,
`categories.service.spec.ts`). Cases for rules HK decided against (depth limit, products only in
categories without sub-categories) are listed in ADR 0036 rather than ported.
