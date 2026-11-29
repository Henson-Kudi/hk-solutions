# ADR 0037: The catalog: brands, models and attributes

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decided by:** Henson
- **Relates to:** ADR 0036 (the catalog: units and categories), plan row 3.8

## Context

The second of three catalog parts. BizTrack's brands, models and attributes were read in full (see
ADR 0036). Three questions were Henson's: whether brand names are unique, which attributes a new
business starts with, and whether brands are linked to categories.

## Decision

### Brands and models

- **A brand's name is unique in the business**, compared without case or accents, archived ones
  included (decided by Henson). BizTrack let two brands share a name, so reports by brand could
  split one brand in two.
- **A model belongs to one brand**, and its name is unique within that brand only: two brands may
  each have a "Pro".
- **Archiving a brand hides its models with it.** A model is added to, or restored under, an
  active brand only.
- **A brand is deleted with its models**, only when no item uses the brand or any of its models.
  A model is deleted only when no item uses it. Otherwise both are archived.
- **Brands are not linked to categories** (decided by Henson, for now). BizTrack used the link
  to narrow the category picker after a brand was chosen. It can come later if merchants ask.

### Attributes and their values

- **An attribute** (Colour, Storage, Size) has a name unique in the business and a way of being
  picked: chips, colour swatches or a list.
- **Its values** (Black, 128 GB, M) are unique within the attribute. A value may carry a colour,
  `#RRGGBB`.
- **Both have an order a person sets**, and new ones go at the end. Variants (part 3) are named by
  their values in the order of their attributes: "Black 128 GB".
- **An attribute may be linked to any active category** (items sit in any category, ADR 0036).
  The link offers the attribute first for items there, and says whether they must choose a value
  of it (by default they must). Deleting a category removes its links.
- **Archiving an attribute hides its values.** A value is added to, or restored under, an active
  attribute only.
- **An attribute is deleted with its values** only when no variant uses it and no category is
  linked to it; variants are named first, since they are what a person cannot undo. A value is
  deleted only when no variant uses it.

### What a business starts with

**Attributes are seeded by what the business sells** (decided by Henson), in its language, only
when it has none yet:

| What it sells       | Attributes                                                   |
| ------------------- | ------------------------------------------------------------ |
| Electronics, phones | Colour (8 colours), Storage (64 to 512 GB), RAM (2 to 16 GB) |
| Clothing            | Size (XS to XXL), Colour                                     |
| Shoes               | Shoe size (EU 36 to 46), Colour                              |
| Pharmacy, health    | Dosage, Form (tablet, syrup, capsule, injection, cream)      |
| Hardware, building  | Size, Material                                               |
| Anything else       | none                                                         |

- Nothing records what a business sells yet. Onboarding (row 4.3) asks, and passes it to
  `seedAttributes`.
- The colours and their swatches are HK's own choice, not copied from BizTrack.

### Storage

Five tables, with row-level security:

- `catalog_brands`, `catalog_models`, `catalog_attributes`, `catalog_attribute_values`,
  `catalog_attribute_links`.
- The database also refuses duplicate names, a model of another business's brand, a colour that
  is not `#RRGGBB`, and deleting an attribute or a category that a link still names.
- Deleting a brand or an attribute deletes its models or values with it.

## Consequences

- `CatalogUsage` gains `brandInUse`, `modelInUse`, `attributeInUse` and `valueInUse`; they answer
  "no" until items and variants exist (part 3).
- The PostgreSQL repository now takes an id generator, for the link rows.

## Open

- Linking brands to categories, if merchants ask.
- More kinds of business and their attributes: the list can grow without changing what was already
  seeded.
