# ADR 0026: Tenancy: settings with branch overrides

- **Status:** Accepted
- **Date:** 2026-11-28
- **Decided by:** Henson
- **Relates to:** ADR 0002 (the universal runtime), ADR 0003 (tenancy and row-level security),
  ADR 0024 and 0025 (accounts, businesses, branches; this is part 3, the last, of row 3.3)

## Context

Plan row 3.3 ends with "business settings with branch overrides (a generic settings resolver used
by pre-orders and more)", and its test of done is "a branch override wins".

The plan gives the example in section 10.2: "`sales.preorders` is set at business level, and each
branch can override it", with six fields, some of whose defaults come from the country pack
("`enabled`: true in CM, false in AE"). It also names settings that are the business's alone:
`branchAccounting` (section 8.3) and `reportingBasis` (section 8.5).

Pre-orders are created offline (section 6), so a till with no connection must be able to read
the settings it works under.

## Decision

### Tenancy stores and resolves settings; it does not know what any of them mean

A setting is declared by the product that owns it, as a `SettingDefinition`:

- a **key**: "sales.preorders";
- every field with its **default** (the product fills these in, from the country pack where the
  pack has a say);
- a **parse** function that checks the fields someone wants to set;
- optionally, a **validate** function for rules that span fields;
- the fields that are **business-only**;
- the **permission** needed to change it.

Tenancy is given the definition with each call. It adds no setting of its own in this pull
request, and the tests use a setting invented for them.

The alternative was a table of setting definitions in tenancy. It was not chosen: every new
setting of every product would then be a change to core, and core would have to import the
products' types.

### Three layers, resolved field by field

For each field, the last of these that has a value wins:

1. the definition's default;
2. what the **business** chose;
3. what the **branch** chose instead.

A branch that overrides one field keeps the business's choice for every other, and goes on
following the business when those change. Only the fields a layer sets are stored for it.

Reading a setting returns every field, and for each one which layer it came from, so a screen
can show "set for this branch" beside a value.

### Clearing a field

A field given `null` is removed from the layer, and the layer below shows through. So `null`
cannot itself be a branch's choice: a field that needs to say "none" gives that a value of its
own. A layer with nothing left in it is removed.

### Some fields are the business's alone

A definition lists the fields a branch may not override. A branch's change that names one is
refused (`TENANCY_SETTING_NOT_OVERRIDABLE`), and the resolver never reads such a field from a
branch's layer, even if one were planted in storage.

### The whole setting is checked where it applies

After a change, the layers are put together as they will apply (for the business, or for that
branch) and the definition's `validate` runs on the result. So a branch cannot choose a value
that is valid alone and nonsense beside the business's other choices.

A change to the business's layer is checked for the business only. It is not checked again for
every branch that overrides something: see "Open".

### Who may read and change

- **Reading** needs no permission: anyone who may be in the business reads its settings, and a
  member limited to some branches reads only those branches'.
- **Changing** needs the permission the definition names, or being the owner. A branch's
  override also needs the branch to be open and one the person may work in.
- All of it goes through the gate of parts 1 and 2: while the business is in `SETUP`, its owner
  only.

### Reading runs offline; changing does not

`readSetting` is declared `offline: true`. It needs the business, its branches and the stored
layers, which a device has from its last sync. One scripted scenario is run on the in-memory
storage and on PostgreSQL, and both must give the same transcript.

### One change to a setting at a time

A change reads a layer, alters it and writes it back. Two at once would each read the old layer
and one's fields would be lost. A change therefore takes a lock on the setting's key within the
business until its transaction ends. A test sends five changes to five different fields at once
and checks all five are there.

### Audit

Each change is written to the business's audit chain with the setting's key, the branch, and
the names of the fields that changed. Not their values: a setting holds whatever its product
puts in it, and the trail cannot be edited later.

## Consequences

- One more table needs Henson's line-by-line review: `settings`. It is tenant-scoped, with one
  row per stored layer, and is not on the list of global tables.
- A product that wants a setting writes a definition and calls `readSetting`. It adds no table.
- A stored field that a later version of a definition no longer has is ignored when read, and
  dropped the next time that layer is changed. Definitions can therefore lose fields without a
  migration. Renaming a field is losing one and gaining another: the old value does not carry
  over.
- Stored values are trusted when read: they were checked when written. A definition that
  tightens a field's rule does not reject values stored before.
- This completes plan row 3.3. Its two tests of done are met: a business in `SETUP` is locked
  for non-owners (ADR 0024), and a branch override wins.

## Open

- **A business's change can leave a branch's combination invalid.** If the business changes a
  field that a branch's `validate` depended on, the branch is not re-checked. Checking every
  overriding branch on each business change is possible; whether to refuse the business's change
  or to flag the branch is a product decision for the first setting that has such a rule.
- **Listing every branch's overrides of a setting**, for a screen that shows them side by side.
- **Defaults from the country pack.** The definition takes its defaults as plain values, so the
  product must build the definition for the business's country. A helper for that belongs with
  the first real setting.
- **Feature flags.** The plan defines a flag as capability ∧ entitlement ∧ setting. The setting
  third is here; the function that joins the three belongs to entitlements (row 3.9).
- **Events for other services**, as for the rest of tenancy (ADR 0025).
