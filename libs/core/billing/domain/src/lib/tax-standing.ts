import { isCountryCode } from '@hk/country-packs/kernel';
import { DomainError, err, ok, type Result } from '@hk/platform/universal';

/**
 * HK's own standing for VAT in each country it serves (ADR 0127): whether
 * HK charges the tax on what it bills businesses there. HK's staff set it,
 * from a date. Until a country has one, HK charges no tax there.
 *
 * The rates are never here: they are the country pack's, by date. This
 * says only which treatment applies to HK's charges.
 *
 * - `registered`: HK is registered and charges the tax on every charge.
 * - `by_customer`: HK is registered, and the business accounts for the tax
 *   itself when it has a tax number (reverse charge); HK charges it when it
 *   has none.
 * - `reverse_charge`: the business accounts for the tax on every charge.
 * - `not_liable`: HK charges no tax there.
 */
export const TAX_STANDING_KINDS = [
  'registered',
  'by_customer',
  'reverse_charge',
  'not_liable',
] as const;
export type TaxStandingKind = (typeof TAX_STANDING_KINDS)[number];

/** The kinds under which HK is registered, and so shows its tax number. */
export const KINDS_WITH_TAX_NUMBER: readonly TaxStandingKind[] = [
  'registered',
  'by_customer',
];

export const TAX_STANDING_ERRORS = {
  /** A field of the standing is not valid. Details name it, never its value. */
  FIELD_INVALID: 'BILLING_TAX_STANDING_INVALID',
  /** The country already has a standing from that instant. */
  EXISTS: 'BILLING_TAX_STANDING_EXISTS',
  /** The country is not one this deployment serves. */
  COUNTRY_NOT_SERVED: 'BILLING_TAX_STANDING_COUNTRY_NOT_SERVED',
} as const;

/** HK's standing in a country, from an instant on, as staff set it. */
export interface TaxStanding {
  id: string;
  /** "CM", "AE". */
  country: string;
  kind: TaxStandingKind;
  /**
   * HK's tax number there, in the pack's canonical form, for the kinds
   * under which HK is registered; null otherwise. An ID number: never
   * logged, never in an audit entry.
   */
  taxNumber: string | null;
  /** ISO instant from which it applies, to charges issued from then on. */
  from: string;
  /** The staff member who set it, and when. */
  setBy: string;
  setAt: string;
}

const invalid = <T>(field: string, reason: string): Result<T> =>
  err(
    new DomainError(
      TAX_STANDING_ERRORS.FIELD_INVALID,
      'A field is not valid.',
      {
        kind: 'validation',
        details: { field, reason },
      },
    ),
  );

const timeOf = (value: unknown): number | null => {
  if (typeof value !== 'string') return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
};

const isKind = (value: unknown): value is TaxStandingKind =>
  typeof value === 'string' &&
  (TAX_STANDING_KINDS as readonly string[]).includes(value);

/**
 * Reads a standing as staff send it.
 *
 * - The kind is one of TAX_STANDING_KINDS.
 * - A tax number is given exactly for the kinds under which HK is
 *   registered, and the country's own check takes it (`taxNumberOf`, the
 *   pack's validator, which never quotes the number).
 * - It starts now or later, never before: a charge already issued keeps
 *   the treatment it was issued with. `from` defaults to now.
 */
export const parseTaxStanding = (
  input: {
    country: unknown;
    kind: unknown;
    taxNumber?: unknown;
    from?: unknown;
  },
  context: {
    now: string;
    /** The pack's check of a tax number; it returns the canonical form. */
    taxNumberOf: (value: string) => Result<string>;
  },
): Result<Pick<TaxStanding, 'country' | 'kind' | 'taxNumber' | 'from'>> => {
  const { country, kind } = input;
  if (typeof country !== 'string' || !isCountryCode(country)) {
    return invalid('country', 'invalid');
  }
  if (!isKind(kind)) return invalid('kind', 'invalid');

  const now = timeOf(context.now);
  if (now === null) return invalid('now', 'invalid');
  const from =
    input.from === undefined || input.from === null ? now : timeOf(input.from);
  if (from === null) return invalid('from', 'invalid');
  if (from < now) return invalid('from', 'in_the_past');

  const wantsNumber = KINDS_WITH_TAX_NUMBER.includes(kind);
  const given = input.taxNumber ?? null;
  if (!wantsNumber) {
    if (given !== null) return invalid('taxNumber', 'not_for_this_kind');
    return ok({
      country,
      kind,
      taxNumber: null,
      from: new Date(from).toISOString(),
    });
  }
  if (typeof given !== 'string' || given.trim() === '') {
    return invalid('taxNumber', 'required');
  }
  const checked = context.taxNumberOf(given);
  if (!checked.ok) return invalid('taxNumber', 'invalid');
  return ok({
    country,
    kind,
    taxNumber: checked.value,
    from: new Date(from).toISOString(),
  });
};

/**
 * The standing in effect at `at`: the one with the latest `from` not after
 * it. Null when none is, and then HK charges no tax.
 */
export const standingAt = (
  standings: readonly TaxStanding[],
  at: string,
): TaxStanding | null => {
  const time = timeOf(at);
  if (time === null) return null;
  let current: TaxStanding | null = null;
  for (const standing of standings) {
    const from = timeOf(standing.from);
    if (from === null || from > time) continue;
    if (current === null || from >= (timeOf(current.from) ?? 0)) {
      current = standing;
    }
  }
  return current;
};
