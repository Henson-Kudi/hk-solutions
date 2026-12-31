import { chargeTaxOf, type ChargeTax } from '@hk/core/billing/domain';
import { toLocalDate } from '@hk/platform/universal';
import type { ChargeTaxRates, TaxStandingStore } from './ports';

/**
 * The tax to issue one of HK's charges with (ADR 0128), or null for none:
 * read inside the business's unit of work, as the charge is issued, and so
 * fixed with it. ⚑ Money path.
 *
 * Without both the standings and the rates, no charge carries tax. The
 * pack is asked for the business's own day: a charge issued at 23:30 UTC
 * on 31 December is taxed at the rate of 1 January in Douala. Its refusal
 * (RATE_NOT_IN_EFFECT) is thrown, and the charge is not issued.
 */
export const taxOfCharge = async (
  ports: { taxStandings?: TaxStandingStore; taxRates?: ChargeTaxRates },
  input: {
    country: string;
    timeZone: string;
    hasTaxNumber: boolean;
    currency: string;
    /** The amount before tax, in the currency's minor units. */
    net: string;
    issuedAt: string;
  },
): Promise<Omit<ChargeTax, 'total'> | null> => {
  const { taxStandings, taxRates } = ports;
  if (!taxStandings || !taxRates) return null;
  const standings = await taxStandings.standingsOf(input.country);
  const tax = chargeTaxOf({
    standings,
    issuedAt: input.issuedAt,
    customerHasTaxNumber: input.hasTaxNumber,
    standardTax: () =>
      taxRates.standardTax({
        country: input.country,
        currency: input.currency,
        net: input.net,
        date: toLocalDate(new Date(input.issuedAt), input.timeZone),
      }),
  });
  if (!tax.ok) throw tax.error;
  return tax.value;
};
