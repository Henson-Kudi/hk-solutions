import type { OfferView, QuoteView } from '@hk/contracts/core-api';
import { Decimal } from '@hk/platform/universal';
import type { Place } from '../api-client';
import { ApiProblem } from '../errors';
import type { BillingPort, Selection } from './billing-port';

/** What a product needs, as the catalog says; a fake needs only these. */
const NEEDS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  tax: [['sales', 'purchases']],
  inventory: [['sales', 'purchases']],
  pos: [['sales'], ['inventory']],
  storefront: [['sales'], ['inventory']],
  payroll: [['hr']],
  assets: [['accounting']],
  crm: [['sales']],
  budgeting: [['accounting']],
  multi_business: [['accounting']],
};

const decimalsOf = (amount: string): number =>
  amount.includes('.') ? (amount.split('.')[1] ?? '').length : 0;

/**
 * Billing for the screens' tests and stories, in memory: an offer per
 * business, and quotes priced from it as core prices them (the base, each
 * product, bundles half up to the minor unit, a year of
 * `yearlyMonthsCharged` months). It counts no extras: nothing is used yet.
 * A business it has no offer for is refused as core refuses where HK
 * sells nothing (404 BILLING_PRICE_BOOK_NOT_FOUND).
 */
export class FakeBilling implements BillingPort {
  /** The methods called, in order: what a test checks was asked. */
  readonly calls: (keyof BillingPort)[] = [];
  /** The selections quoted, as they came. */
  readonly quoted: Selection[] = [];

  private readonly offerFor: (businessId: string) => OfferView | undefined;

  /** The offer of each business, by its id, or a function that finds it. */
  constructor(
    offers:
      | Readonly<Record<string, OfferView>>
      | ((businessId: string) => OfferView | undefined) = {},
  ) {
    this.offerFor =
      typeof offers === 'function'
        ? offers
        : (businessId) => offers[businessId];
  }

  async offer(place: Place) {
    this.calls.push('offer');
    return this.offerOf(place);
  }

  async quote(place: Place, selection: Selection): Promise<QuoteView> {
    this.calls.push('quote');
    this.quoted.push(selection);
    const offer = this.offerOf(place);
    const chosen = new Set<string>(selection.products);
    const priced = offer.products.filter((product) => chosen.has(product.key));
    if (priced.length !== chosen.size)
      throw new ApiProblem({
        status: 422,
        code: 'BILLING_PRODUCT_NOT_OFFERED',
      });
    const lacking = [...chosen].some((key) =>
      (NEEDS[key] ?? []).some((any) => !any.some((each) => chosen.has(each))),
    );
    if (lacking)
      throw new ApiProblem({
        status: 422,
        code: 'BILLING_REQUIREMENT_MISSING',
      });

    const minor = decimalsOf(offer.base.monthly);
    const text = (amount: Decimal) => amount.toFixed(minor);
    const lines: QuoteView['lines'] = [
      {
        kind: 'base',
        key: 'base',
        quantity: 1,
        amount: text(Decimal.from(offer.base.monthly)),
      },
      ...priced.map((product) => ({
        kind: 'product' as const,
        key: product.key,
        quantity: 1,
        amount: text(Decimal.from(product.monthly)),
      })),
    ];
    const taken = new Set<string>();
    for (const bundle of offer.bundles) {
      if (!bundle.products.every((key) => chosen.has(key))) continue;
      if (bundle.products.some((key) => taken.has(key))) continue;
      for (const key of bundle.products) taken.add(key);
      const together = Decimal.sum(
        priced
          .filter((product) => bundle.products.includes(product.key))
          .map((product) => product.monthly),
      );
      lines.push({
        kind: 'bundle',
        key: bundle.key,
        quantity: 1,
        amount: text(
          together
            .times(bundle.discountPercent)
            .dividedBy('100')
            .round(minor, 'HALF_UP')
            .negated(),
        ),
      });
    }
    const monthly = Decimal.sum(lines.map((line) => line.amount));
    const yearly = selection.cycle === 'yearly';
    const monthsCharged = yearly ? offer.yearlyMonthsCharged : 1;
    const included: Record<string, number> = { ...offer.base.included };
    for (const product of priced) {
      for (const [meter, count] of Object.entries(product.included))
        included[meter] = (included[meter] ?? 0) + count;
    }
    return {
      currency: offer.currency,
      cycle: selection.cycle,
      lines,
      monthly: text(monthly),
      periodMonths: yearly ? 12 : 1,
      monthsCharged,
      total: text(monthly.times(Decimal.fromInteger(monthsCharged))),
      included,
      extras: {},
    };
  }

  private offerOf(place: Place): OfferView {
    const offer = this.offerFor(place.businessId);
    if (offer === undefined)
      throw new ApiProblem({
        status: 404,
        code: 'BILLING_PRICE_BOOK_NOT_FOUND',
      });
    return offer;
  }
}
