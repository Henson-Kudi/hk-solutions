import type { HomeFocusKey, OfferView } from '@hk/contracts/core-api';
import {
  PRODUCT_DEPENDENCIES,
  PRODUCT_KEYS,
  dependantsOf,
  optionsOf,
  type ProductKey,
} from '@hk/contracts/product-manifest';

/**
 * The rules of the products step (ADR 0144): what is ticked to start with,
 * what a tick brings with it, and what may not be unticked. Every price is
 * the server's: the screen asks /billing/quote for the selection.
 */

const inCatalogOrder = (keys: Iterable<ProductKey>): ProductKey[] => {
  const chosen = new Set(keys);
  return PRODUCT_KEYS.filter((key) => chosen.has(key));
};

const offeredKeys = (offer: OfferView): Set<ProductKey> =>
  new Set(offer.products.map((product) => product.key));

/**
 * Adds what the selection needs, among what is offered, until nothing more
 * follows. A requirement that any one of several products meets, and none
 * is ticked, is met by the first of them offered, in catalog order: the
 * person may tick another and untick it.
 */
export const completeSelection = (
  selection: Iterable<ProductKey>,
  offer: OfferView,
): ProductKey[] => {
  const offered = offeredKeys(offer);
  const chosen = new Set(selection);
  let changed = true;
  while (changed) {
    changed = false;
    for (const key of [...chosen]) {
      for (const requirement of PRODUCT_DEPENDENCIES[key]) {
        const options = optionsOf(requirement);
        if (options.some((option) => chosen.has(option))) continue;
        const first = PRODUCT_KEYS.find(
          (option) => options.includes(option) && offered.has(option),
        );
        if (first !== undefined) {
          chosen.add(first);
          changed = true;
        }
      }
    }
  }
  return inCatalogOrder(chosen);
};

/**
 * What is ticked when the step opens, from the person's role (Henson,
 * 2027-01-02): Accounting for an accountant, Invoicing & Sales for
 * everyone else, each only where it is offered. Otherwise nothing.
 */
export const startingSelection = (
  offer: OfferView,
  focus: HomeFocusKey | null,
): ProductKey[] => {
  const offered = offeredKeys(offer);
  const wanted: ProductKey[] =
    focus === 'accountant' ? ['accounting', 'sales'] : ['sales'];
  const first = wanted.find((key) => offered.has(key));
  return first === undefined ? [] : completeSelection([first], offer);
};

/** Ticks a product, and what it needs with it. */
export const tick = (
  selection: readonly ProductKey[],
  key: ProductKey,
  offer: OfferView,
): ProductKey[] => completeSelection([...selection, key], offer);

export type Untick =
  | { readonly ok: true; readonly selection: ProductKey[] }
  /** Others ticked need it: they are to be unticked first. */
  | { readonly ok: false; readonly neededBy: ProductKey[] };

/** Unticks a product, unless another ticked one needs it. */
export const untick = (
  selection: readonly ProductKey[],
  key: ProductKey,
): Untick => {
  const neededBy = dependantsOf(key, selection);
  return neededBy.length > 0
    ? { ok: false, neededBy }
    : { ok: true, selection: selection.filter((each) => each !== key) };
};

/** The ticked products each one ticked is needed by: why it cannot go. */
export const neededByOf = (
  selection: readonly ProductKey[],
): Partial<Record<ProductKey, ProductKey[]>> => {
  const needed: Partial<Record<ProductKey, ProductKey[]>> = {};
  for (const key of selection) {
    const by = dependantsOf(key, selection);
    if (by.length > 0) needed[key] = by;
  }
  return needed;
};

/**
 * What the yearly price saves against paying monthly for a year: the
 * months not charged. Zero when a year costs twelve months.
 */
export const monthsFree = (offer: OfferView): number =>
  Math.max(0, 12 - offer.yearlyMonthsCharged);
