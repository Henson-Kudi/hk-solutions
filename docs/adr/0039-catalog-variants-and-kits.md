# ADR 0039: The catalog: variants and kits

- **Status:** Accepted
- **Date:** 2026-12-01
- **Decided by:** Henson
- **Relates to:** ADR 0037 (attributes), ADR 0038 (items), plan row 3.8

## Context

The last catalog PR, completing plan row 3.8. BizTrack had variants (from attribute options) and
"composite" products (bundles). Two questions were Henson's: how a variant's code is made, and
whether a kit's parts may change after it is created. A third came first: whether bundles belong in
the catalog at all, or are promotions.

## Decision

### Kits, not promotions (decided by Henson)

A **kit** is something the shop sells as one thing, with its own code, barcode and price, made of
other items: a school kit, a hamper, a phone sold with its case.

- It is one line on an invoice.
- Selling it takes its parts' stock. It holds none itself, so how many can be sold depends on its
  parts (inventory, row 6).
- **A promotion** (buy one get two, 10% off) is a pricing rule on items that exist. It changes no
  item, and comes as its own feature with sales and the till.

How a kit is made:

- **A kit is a third kind of item, beside goods and services.** It is never stocked, and has no
  packaging and no serial number.
- **It has one or more parts.** BizTrack's code allowed one; its spec said two.
  - A part is an item, or a variant of an item that has variants, in a quantity of its base unit.
  - The quantity is a whole number in a unit counted whole, or up to three decimals in one that
    is weighed or measured (0.5 kg of rice).
  - A part may be a service (a phone with its installation).
  - A part is never the kit itself and never another kit.
  - A part added must be active; one already there may have been archived since.
- **Its parts may change until the kit is sold** (decided by Henson). After that its recipe is
  fixed, so past invoices and the stock they took stay explained; a new recipe is a new kit. Its
  price may still change.
- **An item or a variant that a kit names is in use**, and is not deleted.

### Variants

- **Variants belong to goods only:** never to a service or a kit.
- **A variant is either one value per attribute** (Black, 128 GB) **or a name of its own** ("Édition
  limitée"). It may have its own barcode, price and cost. Without its own price or cost, it uses
  the item's.
- **Making many at once:** a person picks values of some attributes and gets every combination.
  - Attributes go in their order, and each attribute's values in theirs. Each combination is named
    by its values in that order: "Noir 128 Go".
  - An override may leave a combination out, rename it, or price it.
  - A preview shows the list without making anything.
  - Asked again, it makes only the combinations the item does not have yet.
- **No two variants of an item share values** (in any order) **or a name.** A variant named freely
  never clashes on values.
- **A variant's code is its item's code, `/`, and a number:** `TEL-K3J9QX/2` (decided by Henson).
  It is fixed for good. An item's code never holds `/`, so a variant's never clashes with an item's.
- **Scanning:**
  - A variant's barcode finds the variant and its item.
  - So does its code, typed in any letters.
  - An item's own barcode or code finds the item, as before.
- **Archived rather than deleted**, like everything in the catalog. A variant is deleted only when
  nothing ever used it.
- Deleting an item deletes its variants, which must all be unused.
- **An attribute or a value that a variant has is in use** (ADR 0037 left this to this PR).

### Offline, storage

- **Listing variants and previewing combinations work offline.** Making and changing need the
  server, which numbers variants and keeps barcodes unique.
- **`catalog_variants`:** unique within an item by values and by name.
- **`catalog_kit_parts`:** one row per part, in order.
- **Variant barcodes** join the one barcode table, so a barcode belongs to one item, packaging or
  variant.
- **The database also refuses** a kit that is its own part, a part quantity of nothing, and the
  deletion of an item or variant a kit names.

## Consequences

- `CatalogUsage` gains `variantInUse`. The catalog itself answers for variants (attributes and
  values in use) and kits (items and variants in use).
- `findItemByCode` returns the variant as well, when a variant's barcode or code was scanned.
- Plan row 3.8 is complete.

## Open

- How many of a kit can be sold now, from its parts' stock: with inventory (row 6).
- Promotions: with sales and the till.
- Moving stock between an item without variants and its first variants: with inventory.
