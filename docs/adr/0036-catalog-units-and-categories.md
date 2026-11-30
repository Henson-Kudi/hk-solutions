# ADR 0036: The catalog: units of measure and categories

- **Status:** Accepted
- **Date:** 2026-11-29
- **Decided by:** Henson
- **Relates to:** plan row 3.8; ADR 0033 (contacts, archive rather than delete)

## Context

Plan row 3.8 asks for `core/catalog`: items, variants, attributes, units, brands, categories, the
serial flag and bundles, "from BizTrack's model", done when BizTrack's catalog cases are ported as
tests. BizTrack's catalog was read in full: its rules, its 123 catalog cases, and the places where
its documents and its code disagree. The catalog comes in three PRs:

1. units and categories (this one);
2. brands, models, attributes, and the attributes each kind of business starts with;
3. items, packagings, variants, bundles and the serial flag.

What belongs elsewhere stays there:

- serial numbers themselves, stock and costing: inventory (row 6.1);
- web addresses, images and online publishing: the storefront;
- plan quotas: billing.

## Decision

### Units of measure

- **System units** are the same in every business and are not stored: piece, box, packet, bottle,
  sachet, service, kilogram, gram, litre, millilitre, metre. They are named in English and French,
  and their ids are `system:<key>`. A business never changes, archives or deletes them.
- **A business adds its own**, named in its own language: a name (up to 50 characters), an
  optional abbreviation (up to 10), what it measures (quantity, weight, volume, length, other),
  and whether quantities in it take decimals.
  - Decimals follow what it measures unless the business says otherwise: weights, volumes and
    lengths take decimals; counts do not.
  - This replaces BizTrack's "variable quantity" kind of product: whether 1.5 is allowed depends
    on the unit, not on the product.
- **Names are unique in the business**, compared without case, accents or punctuation. Archived
  units count, and so do the system units' names in every language.
- **No conversions between units.** How many pieces a carton holds is the item's business, as its
  packagings, decided by Henson: a carton of one product holds 24, of another 48. Stock is always
  counted in the item's base unit.
- **While items use a unit**, what it measures and whether it takes decimals stay fixed: stock
  already counted in it would change meaning. It may still be renamed or archived.

### Categories

- **A tree of any depth**, and an item may sit in any category, not only in one without
  sub-categories (decided by Henson). BizTrack stopped at three levels and allowed products only
  in categories with no sub-categories. So its "max depth", "not a leaf", "parent has products"
  and "re-parenting a category with children" rules have no counterpart here.
- **A category never sits under itself or one of its own sub-categories**, at any depth.
- **Its parent is an active category** of the same business, or it sits at the top.
- **Two categories under the same parent never share a name**, compared without case or accents,
  archived ones included. BizTrack did not check this at all.
- **Moving a category moves its whole branch.**

### Archive rather than delete

Units and categories are archived, as contacts are: hidden from pickers, kept for what already
uses them.

- **A category is archived** only once its sub-categories are, and comes back only under an active
  parent.
- **Deleting** is for mistakes only: a unit or a category that nothing ever used, and for a
  category, one with no sub-categories at all.

### Offline, permissions, storage

- **The lists work offline:** a till reads the catalog it last synced. Every change needs the
  server, which keeps names unique and the tree whole.
- **A change names the version the person saw;** a change made since is not overwritten.
- **A new core permission resource, `catalog`:**
  - `view`: the manager, the accountant, the cashier, the storekeeper and the viewer;
  - `configure` (units and categories): the manager and the storekeeper.
- **Two tables**, `catalog_units` and `catalog_categories`, with row-level security. The database
  also refuses a duplicate name, a parent of another business, a category that is its own parent,
  and the deletion of a category that still has sub-categories.

## Consequences

- Items (part 3) refer to a unit by id: a system unit's `system:<key>` or a business unit's UUID.
  The item's column for it is text.
- `CatalogUsage` says whether items use a unit or a category; it answers "no" until items exist.

## Open

- Arabic names of the system units, with Arabic (plan: later).
- A category's colour, icon, image and order on screen: with the apps that show them.
