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
  /**
   * How an address is written there (ADR 0114): its lines in print order,
   * each with its parts side by side. A part not listed is not asked for.
   */
  addressFormat: {
    lines: readonly (readonly {
      part: string;
      label: LocalizedText;
      required: boolean;
      /** A fixed list to choose from; empty for free text. */
      options: readonly { key: string; label: LocalizedText }[];
      /** Printed before the value: "P.O. Box". */
      prefix: LocalizedText | null;
    }[])[];
    /** Parts a screen starts from a registration field, by the field's key. */
    prefill: Readonly<Record<string, string>>;
  };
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
      requiredFrom: field.requiredFrom ?? 'start',
      kind: field.kind,
      options: (field.options ?? []).map(({ key, label }) => ({ key, label })),
      sensitive: field.sensitive ?? false,
    })),
    addressFormat: {
      lines: pack.address.lines.map((line) =>
        line.map((def) => ({
          part: def.part,
          label: def.label,
          required: def.required,
          options: (def.options ?? []).map(({ key, label }) => ({
            key,
            label,
          })),
          prefix: def.prefix ?? null,
        })),
      ),
      prefill: Object.fromEntries(
        Object.entries(pack.address.prefill ?? {}).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
    },
  }));
