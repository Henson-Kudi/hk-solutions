import type { LocalizedText, Result } from '@hk/platform/universal';

/** A choice of a country's: a legal form, an emirate. */
export interface SetupOption {
  readonly key: string;
  readonly label: LocalizedText;
}

/** A registration field of a country's, as its pack gives it. */
export interface SetupField {
  readonly key: string;
  readonly label: LocalizedText;
  readonly required: boolean;
  /** A required field may wait for the first invoice (ADR 0139). */
  readonly requiredFrom?: 'start' | 'first_invoice';
  readonly kind: 'text' | 'select';
  readonly options?: readonly SetupOption[];
  readonly sensitive?: boolean;
  /** The canonical value, or why not. Errors never quote the input. */
  validate?(value: string): Result<string, unknown>;
}

/**
 * What setting a business up needs to know of its country: the part of a
 * country pack the screens read. Client libraries do not import packs, so
 * the app passes its packs in; they already have this shape.
 */
export interface CountrySetup {
  /** ISO 3166-1 alpha-2: "CM". */
  readonly code: string;
  readonly name: LocalizedText;
  readonly currencies: { readonly functional: readonly string[] };
  readonly fiscal: { readonly defaultYearStartMonth: number };
  readonly business: {
    readonly legalForms: readonly {
      readonly key: string;
      readonly name: LocalizedText;
    }[];
    readonly registrationFields: readonly SetupField[];
  };
}

/**
 * The fields asked for when a business starts: those required from the
 * start. The rest wait as tasks on Home, as the NIU does (ADR 0139).
 */
export function fieldsAtStart(country: CountrySetup): readonly SetupField[] {
  return country.business.registrationFields.filter(
    (field) => field.required && (field.requiredFrom ?? 'start') === 'start',
  );
}
