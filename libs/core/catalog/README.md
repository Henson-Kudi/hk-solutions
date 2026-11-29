# core/catalog

What a business sells and buys, and how it is organised (plan row 3.8). Decisions and their
reasons: `docs/adr/0036` (units, categories) and `docs/adr/0037` (brands, attributes).

It holds units of measure, categories, brands and models, attributes and their values. Items,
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

## Brands and attributes

- **A brand's name is unique in the business**; a model's within its brand. A brand is deleted with
  its models only if no item uses either.
- **An attribute's name is unique in the business**; a value's within its attribute. Both keep the
  order a person sets, which names variants ("Black 128 GB").
- **An attribute may be linked to any category**, to be offered first there.
- `seedAttributes` gives a business with no attributes those that fit what it sells, in its
  language.

## Using it

- Lists (`listUnits`, `listCategories`, `listBrands`, `listAttributes`) work offline. Every change needs the server and
  `catalog:configure`.
- A change passes the `version` the person saw.
- Every storage passes `catalogRepositoryConformance`, and gives `CATALOG_PARITY_TRANSCRIPT` when
  it runs `runCatalogParityScenario`.

## Tests ported from BizTrack

Each test that ports a BizTrack case names the BizTrack test it comes from (`unit-rules.test.ts`,
`units.test.ts`, `unit-of-measures.service.spec.ts`, `catalog-rules.test.ts`,
`categories.service.spec.ts`, `brands.service.spec.ts`, `attribute-groups.service.spec.ts`,
`catalog-usage.int-spec.ts`). Cases for rules HK decided against (depth limit, products only in
categories without sub-categories) are listed in ADR 0036 rather than ported.
