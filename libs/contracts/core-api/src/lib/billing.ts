import { PRODUCT_KEYS } from '@hk/contracts/product-manifest';
import { z } from 'zod';

/**
 * What a business has of HK's products, and what it pays for them (ADR 0045,
 * ADR 0048, ADR 0101).
 *
 * Every amount is a decimal string in the currency's minor units, and every
 * instant is ISO 8601.
 *
 * Nothing here says that a charge was paid: that is core/payments' to tell
 * billing, never a person's (ADR 0101).
 */
export const ENTITLEMENTS_PREFIX = '/entitlements';
export const BILLING_PREFIX = '/billing';

export const CORE_BILLING_ROUTES = {
  /** GET: where each product stands. Any member. */
  entitlements: '/entitlements',
  /** GET: the subscription, what is owed, and the credit. `billing:view`. */
  account: '/billing',
  /** GET: what a choice of products would cost. `billing:view`. */
  quote: '/billing/quote',
  /** GET: what it may choose, at what price, and the trial. `billing:view`. */
  offer: '/billing/offer',
  /** POST: the charge for the next period, to pay it. `billing:manage`. */
  charges: '/billing/charges',
  /** POST: adds products. `billing:manage`. */
  addProducts: '/billing/products',
  /** POST: drops products, when the period ends. `billing:manage`. */
  removeProducts: '/billing/products/remove',
  /** PUT: monthly or yearly, from the next period. `billing:manage`. */
  cycle: '/billing/cycle',
  /** POST: not renewed. `billing:manage` and a step-up. */
  cancel: '/billing/cancel',
  /** POST: undoes a cancellation. `billing:manage`. */
  resume: '/billing/resume',
} as const;

const product = z.enum(PRODUCT_KEYS);
const cycle = z.enum(['monthly', 'yearly']);
const counts = z.record(z.string(), z.number());

export const entitlementView = z.object({
  /** A product, or `core`, which every business has and never loses. */
  product: z.enum(['core', ...PRODUCT_KEYS]),
  /**
   * TRIAL, ACTIVE and OVERDUE: fully usable. READ_ONLY: seen, not changed.
   * ARCHIVED: neither, until it is paid for again.
   */
  standing: z.enum(['TRIAL', 'ACTIVE', 'OVERDUE', 'READ_ONLY', 'ARCHIVED']),
  /** When full use ends, before HK's days of grace. Null for core. */
  endsAt: z.string().nullable(),
  /**
   * When what it has now next changes, or null. A period paid for in
   * advance is not in it: that one starts then (`period` of /billing).
   */
  nextChangeAt: z.string().nullable(),
  /** How many of each thing it includes: { users: 3 }. More is charged. */
  included: counts,
});
export type EntitlementView = z.infer<typeof entitlementView>;

export const entitlementList = z.object({
  entitlements: z.array(entitlementView),
});
export type EntitlementList = z.infer<typeof entitlementList>;

/** `?products=sales,pos&cycle=monthly`. */
export const quoteQuery = z.strictObject({
  products: z
    .string()
    .max(500)
    .transform((value) => value.split(','))
    .pipe(z.array(product).min(1).max(PRODUCT_KEYS.length)),
  cycle,
});
export type QuoteQuery = z.infer<typeof quoteQuery>;

export const quoteView = z.object({
  currency: z.string(),
  cycle,
  lines: z.array(
    z.object({
      kind: z.enum(['base', 'product', 'extra', 'bundle']),
      /** "base", a product, what is counted ("users"), or a bundle's key. */
      key: z.string(),
      /** 1, or how many extras. */
      quantity: z.number(),
      /** Per month. Negative for a bundle's discount. */
      amount: z.string(),
    }),
  ),
  /** The sum of the lines: one month. */
  monthly: z.string(),
  /** The months a period covers, and how many of them are charged. */
  periodMonths: z.number(),
  monthsCharged: z.number(),
  /** What one period costs. */
  total: z.string(),
  included: counts,
  /** How many of each are past what is included. */
  extras: counts,
});
export type QuoteView = z.infer<typeof quoteView>;

const amount = z.string();
const meterTier = z.object({
  /** Extras up to this many at this price; null for the last tier. */
  upTo: z.number().nullable(),
  /** Per extra, per month. */
  unitPrice: amount,
});

/**
 * What a business may choose of HK's products, and at what price (ADR
 * 0144): what its price book sells and its country offers. A selection is
 * then priced by /billing/quote.
 */
export const offerView = z.object({
  currency: z.string(),
  /** The platform fee per business, per month, and what it includes. */
  base: z.object({ monthly: amount, included: counts }),
  /** In catalog order. */
  products: z.array(
    z.object({
      key: product,
      /** BETA: offered, and still being finished in this country. */
      status: z.enum(['AVAILABLE', 'BETA']),
      /** Per month. */
      monthly: amount,
      included: counts,
    }),
  ),
  /** Products that cost less together. */
  bundles: z.array(
    z.object({
      key: z.string(),
      products: z.array(product),
      /** "10" for ten per cent off the monthly prices of its products. */
      discountPercent: z.string(),
    }),
  ),
  /** The price of extras past what is included, by what is counted. */
  meters: z.record(z.string(), z.array(meterTier)),
  /** Months charged for a year: 10 for "pay 10, get 12". */
  yearlyMonthsCharged: z.number(),
  /** How long a trial lasts. A product tried before has none. */
  trialDays: z.number(),
});
export type OfferView = z.infer<typeof offerView>;

export const chargeView = z.object({
  id: z.uuid(),
  kind: z.enum(['first', 'renewal', 'restart', 'addition']),
  status: z.enum(['OPEN', 'PAID', 'EXPIRED', 'CANCELLED']),
  currency: z.string(),
  amount: z.string(),
  /** Credit used towards it when it was issued. */
  creditApplied: z.string(),
  /** What must be paid, in full: less or more is kept as credit. */
  due: z.string(),
  issuedAt: z.string(),
  /** From this instant it can no longer be paid. */
  expiresAt: z.string(),
  paidAt: z.string().nullable(),
  /** The products the business has once it is paid. */
  products: z.array(product),
  cycle,
  /** How its price was worked out, when it was issued. */
  quote: quoteView,
});
export type ChargeView = z.infer<typeof chargeView>;

export const subscriptionView = z.object({
  products: z.array(product),
  cycle,
  /**
   * What is paid for. Null until the first payment. Paid during a trial,
   * it starts when the trial ends.
   */
  period: z.object({ startsAt: z.string(), endsAt: z.string() }).nullable(),
  /** Null when it never had a trial. */
  trialEndsAt: z.string().nullable(),
  /** It ends with its period, and is not renewed. */
  cancelled: z.boolean(),
  /** What changes at the next renewal, and not before. */
  atRenewal: z.object({
    removeProducts: z.array(product),
    cycle: cycle.nullable(),
    /** New prices start from this instant. Null when none are coming. */
    newPricesFrom: z.string().nullable(),
  }),
});
export type SubscriptionView = z.infer<typeof subscriptionView>;

export const billingAccountView = z.object({
  /** Null until it chooses its products. */
  subscription: subscriptionView.nullable(),
  /** To pay for the next period, or null. */
  openCharge: chargeView.nullable(),
  /** To pay for products added meanwhile, or null. */
  openAddition: chargeView.nullable(),
  /** What HK holds for the business, by currency: { XAF: "5000" }. */
  credit: z.record(z.string(), z.string()),
  /** Every charge, newest first. */
  charges: z.array(chargeView),
  /** Every change to the credit, oldest first. */
  creditEntries: z.array(
    z.object({
      id: z.uuid(),
      currency: z.string(),
      /** Signed: added to the credit, or taken from it. */
      amount: z.string(),
      reason: z.enum(['payment_credited', 'credit_applied', 'credit_returned']),
      chargeId: z.uuid().nullable(),
      at: z.string(),
    }),
  ),
});
export type BillingAccountView = z.infer<typeof billingAccountView>;

export const changeProductsRequest = z.strictObject({
  products: z.array(product).min(1).max(PRODUCT_KEYS.length),
});
export type ChangeProductsRequest = z.infer<typeof changeProductsRequest>;

export const switchCycleRequest = z.strictObject({ cycle });
export type SwitchCycleRequest = z.infer<typeof switchCycleRequest>;

/** What a change did. Refused with 409 when something else changed first. */
export const billingChangeView = z.object({
  subscription: subscriptionView,
  /**
   * To pay before the added products are given. Null when there is nothing
   * to pay now. `PAID` when credit covered it: they are given already.
   */
  addition: chargeView.nullable(),
  /**
   * The charge for the next period, made again because the open one no
   * longer matched. Null when none was open.
   */
  periodCharge: chargeView.nullable(),
});
export type BillingChangeView = z.infer<typeof billingChangeView>;
