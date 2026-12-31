import { ok, type Result } from '@hk/platform/universal';
import { standingAt, type TaxStanding } from './tax-standing';

/**
 * The tax on one of HK's charges (ADR 0128). ⚑ Money path.
 *
 * HK's prices are before tax: the tax is added on top. Which treatment
 * applies is decided by HK's standing in the business's country at the
 * instant the charge is issued (ADR 0127), and it is fixed then: a
 * standing set later never changes a charge already issued.
 *
 * - No standing in effect: no tax, and the charge carries no tax at all,
 *   as every charge did before.
 * - `registered`: the standard tax, as the country pack works it out on
 *   the net amount, at the pack's rounding.
 * - `by_customer`: reverse charge when the business has a tax number,
 *   the standard tax when it has none.
 * - `reverse_charge`: no tax charged; the business accounts for it.
 * - `not_liable`: no tax charged.
 *
 * The rules were fixed, with their tests, before this code: see
 * charge-tax.failure.spec.ts.
 */

/** What a charge records when a standing was in effect. */
export const CHARGE_TAX_TREATMENTS = [
  'standard',
  'reverse_charge',
  'not_liable',
] as const;
export type ChargeTaxTreatment = (typeof CHARGE_TAX_TREATMENTS)[number];

/** The tax a charge was issued with. */
export interface ChargeTax {
  treatment: ChargeTaxTreatment;
  /** The standing it came from. */
  standingId: string;
  /** The pack's tax code applied: "TVA_STD"; null when no tax was charged. */
  taxCode: string | null;
  /** In the currency's minor units; "0" unless the treatment is standard. */
  amount: string;
  /** The net amount plus the tax: what the charge costs before credit. */
  total: string;
}

/** The standard tax on an amount, as the country pack works it out. */
export interface StandardTax {
  amount: string;
  /** The pack's code: "TVA_STD", "VAT_STD". */
  taxCode: string;
}

/**
 * The tax to issue a charge with, or null when no standing is in effect at
 * `issuedAt`. `standardTax` is asked only when the standard tax applies;
 * its refusal (RATE_NOT_IN_EFFECT when the pack has no rate for the day)
 * is the answer, so a charge is never issued without the tax HK owes.
 */
export const chargeTaxOf = (input: {
  /** Every standing of the business's country (TaxStandingStore.standingsOf). */
  standings: readonly TaxStanding[];
  issuedAt: string;
  /** Whether the business's registration holds its country's tax number. */
  customerHasTaxNumber: boolean;
  standardTax: () => Result<StandardTax>;
}): Result<Omit<ChargeTax, 'total'> | null> => {
  const standing = standingAt(input.standings, input.issuedAt);
  if (standing === null) return ok(null);
  const none = (treatment: ChargeTaxTreatment) =>
    ok({ treatment, standingId: standing.id, taxCode: null, amount: '0' });
  const standard = (): Result<Omit<ChargeTax, 'total'>> => {
    const tax = input.standardTax();
    if (!tax.ok) return tax;
    return ok({
      treatment: 'standard',
      standingId: standing.id,
      taxCode: tax.value.taxCode,
      amount: tax.value.amount,
    });
  };
  switch (standing.kind) {
    case 'registered':
      return standard();
    case 'by_customer':
      return input.customerHasTaxNumber ? none('reverse_charge') : standard();
    case 'reverse_charge':
      return none('reverse_charge');
    case 'not_liable':
      return none('not_liable');
  }
};
