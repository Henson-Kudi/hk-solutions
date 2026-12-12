import type { BusinessPack } from '@hk/core/tenancy/domain';
import type { LocalizedText } from '@hk/platform/universal';

/**
 * What each country asks of a business, for the screens that create one or
 * change its details: its legal forms, its registration fields and its
 * defaults. Each country's pack says it; nothing here knows a country.
 */
export interface CountryRequirements {
  /** ISO 3166-1 alpha-2. */
  code: string;
  name: LocalizedText;
  /** Currencies its books may be kept in, the default first. */
  currencies: readonly string[];
  /** IANA time zones, the default first. */
  timeZones: readonly string[];
  /** The usual first month of the fiscal year, 1 to 12. */
  fiscalYearStartMonth: number;
  legalForms: readonly { key: string; name: LocalizedText }[];
  registrationFields: readonly {
    key: string;
    label: LocalizedText;
    required: boolean;
    kind: 'text' | 'select';
    /** The choices of a select field; empty for a text one. */
    options: readonly { key: string; label: LocalizedText }[];
    /** An ID number: hide it on screen. */
    sensitive: boolean;
  }[];
}

/** The countries served. On the server, the pack registry. */
export interface CountryPacks {
  all(): readonly (BusinessPack & { readonly name: LocalizedText })[];
}

export const countryRequirements = (
  packs: CountryPacks,
): CountryRequirements[] =>
  packs.all().map((pack) => ({
    code: pack.code,
    name: pack.name,
    currencies: pack.currencies.functional,
    timeZones: pack.timeZones,
    fiscalYearStartMonth: pack.fiscal.defaultYearStartMonth,
    legalForms: pack.business.legalForms.map(({ key, name }) => ({
      key,
      name,
    })),
    registrationFields: pack.business.registrationFields.map((field) => ({
      key: field.key,
      label: field.label,
      required: field.required,
      kind: field.kind,
      options: (field.options ?? []).map(({ key, label }) => ({ key, label })),
      sensitive: field.sensitive ?? false,
    })),
  }));
