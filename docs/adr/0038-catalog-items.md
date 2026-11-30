# ADR 0038: The catalog: items, codes, prices and packagings

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decided by:** Henson
- **Relates to:** ADR 0036 (units, categories), ADR 0037 (brands, attributes), plan row 3.8

## Context

The third catalog part brings items. It comes in two PRs: this one (items, their codes,
barcodes, prices, tax code, packagings and the serial flag) and the next (variants and kits).

## Decision

### What an item is

- **Goods or a service.** That, and whether each unit sold has a serial number (IMEI, serial
  number or barcode), are fixed once the item exists: stock and sales already counted would
  change meaning. BizTrack froze them too.
- **Goods are stocked unless told otherwise, and counted in their base unit**, a piece by default.
  A service is never stocked, is counted in services, and has no packaging or serial number.
- **A serial number needs stocked goods in a whole-number unit:** one phone at a time, never 1.5.
- **The base unit and whether it is stocked change only while nothing uses the item.**
- BizTrack's "variable quantity" kind is gone: whether 1.5 is allowed now depends on the unit
  (ADR 0036).

### Codes and barcodes (decided by Henson)

- **Every item has a code (SKU), in capitals:** letters, digits, `-` and `_`. It is unique in the
  business, archived items included.
- **When the merchant gives none, HK makes one up:** three letters of the category's name, or
  `GEN`, then six characters no one confuses (no 0, O, 1 or I). For example `TEL-K3J9QX`.
- **Once set, the code never changes**, so labels already printed and documents already issued
  keep matching. Sending the same code in other letters, or none, keeps it.
- **A barcode is optional and may change.** It is any text, with no check digit required: shops
  print their own labels (BizTrack's ruling R17).
- **One barcode, one item** in the business: an item's own barcode and its packagings' barcodes are
  never shared.
- **A scanned barcode says which packaging it is**, so the till knows a carton from a bottle.
- **How a barcode is printed** (EAN-13, EAN-8, UPC-A, QR, Code 128) is worked out for labels, and is
  never a reason to refuse one.

### Prices and tax (decided by Henson)

- **An item has a selling price and an optional cost**, as exact decimals in the business's
  currency, with no more decimals than the currency has. Zero is allowed. Nothing above ten digits.
- **The tax code comes from the country pack**, never a typed rate. A new item gets the pack's
  usual code for sales.
- **The margin** (what is left of the price once the cost is paid) is worked out for display, not
  stored.
- **Price lists for customer groups** come later, with sales.

### Packagings (decided by Henson)

- **An item comes in packagings:** a pack of 6, a carton of 24.
  - Each has a name unique within the item, a whole number of base units (2 or more), and
    optionally its own barcode and its own price.
  - With no price of its own, a packaging is that number of units at the item's price.
  - At most 10 per item.
- **Stock is always counted in the base unit.** Units never convert into one another.

### Archive, delete, offline, permissions

- **Archived rather than deleted.** An item is deleted only when nothing ever used it, which sales,
  purchases and stock will report through `CatalogUsage`.
- **Units, categories, brands and models that items name are in use**, even by archived items, and
  are not deleted.
- **Finding items works offline:** by name, code or barcode, a page at a time, or by a scanned code.
  Creating and changing need the server, which keeps codes and barcodes unique.
- **New permissions:** `catalog:create`, `catalog:update` and `catalog:archive`, held by the
  manager and the storekeeper.
- **The audit trail** records which fields changed and the item's code, never a price.

### Storage

- **`catalog_items`:** prices kept as exact text ("12.50" reads back as "12.50"). Packagings are
  kept with the item.
- **`catalog_barcodes`:** one row per barcode, the item's and its packagings', so the database keeps
  each barcode to one item in the business.
- **The database also refuses** a stocked service, a serial number on a service, a code in small
  letters, and a price that is not a plain decimal.
- Deleting an item deletes its barcode rows.

## Consequences

- `CatalogProfiles` gives the business's currency and the pack's tax codes. Without it, items are
  refused.
- `CatalogUsage` gains `itemInUse`. The catalog now checks its own items when a unit, category,
  brand or model is to be deleted.

## Open

- Variants and kits: the next PR.
- Price lists per customer group, and promotions: with sales and the till.
- Images and online publishing: with the storefront.
