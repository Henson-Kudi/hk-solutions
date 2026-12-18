import {
  DomainError,
  err,
  localize,
  localizedText,
  ok,
  parseLocalizedText,
  type Locale,
  type LocalizedText,
  type Result,
} from '@hk/platform/universal';

/**
 * A postal address, for a business, a branch and a contact (ADR 0114).
 *
 * One shape everywhere; the country's pack says which parts are shown, what
 * they are called, which are required and how they are printed. A part the
 * format does not show cannot be stored. The address's country is not a part:
 * a business's and a branch's is the business's, and a contact holds its own.
 */
export const ADDRESS_PARTS = [
  /** Street and number, building, or a landmark. */
  'line1',
  'line2',
  /** District: "quartier" in Cameroon, "area" in the UAE. */
  'area',
  'city',
  /** Region, state or emirate. */
  'region',
  'postalCode',
  /** "B.P." in Cameroon, "P.O. Box" in the UAE. */
  'poBox',
] as const;

export type AddressPart = (typeof ADDRESS_PARTS)[number];

/** An address as stored: only the parts that are filled, each trimmed. */
export type Address = Partial<Record<AddressPart, string>>;

/** A value of a fixed list: the same shape as a registration field's option. */
export interface AddressOption {
  readonly key: string;
  readonly label: LocalizedText;
}

export interface AddressPartDef {
  readonly part: AddressPart;
  readonly label: LocalizedText;
  readonly required: boolean;
  /**
   * A fixed list, for a part whose values the country fixes (Cameroon's
   * regions, the UAE's emirates). The option's key is stored; its label is
   * printed. Absent: free text.
   */
  readonly options?: readonly AddressOption[];
  /** Printed before the value: "B.P. 1234". */
  readonly prefix?: LocalizedText;
}

/**
 * How a country writes an address: its lines, in print order, each holding
 * one or more parts printed side by side. A part not listed is hidden.
 */
export interface AddressFormat {
  readonly lines: readonly (readonly AddressPartDef[])[];
  /**
   * Parts a screen starts from the business's legal details: the part, and
   * the key of the registration field whose value it takes (ADR 0114). A
   * suggestion only: the person may change it, since a business licensed in
   * one place may work from another. The field must be a select field whose
   * every option the part also lists.
   */
  readonly prefill?: Readonly<Partial<Record<AddressPart, string>>>;
}

export const ADDRESS_ERRORS = {
  /** Not an object of parts, or a part that is not text. */
  INVALID: 'ADDRESS_INVALID',
  /** A part this country's format does not show. */
  PART_UNKNOWN: 'ADDRESS_PART_UNKNOWN',
  PART_REQUIRED: 'ADDRESS_PART_REQUIRED',
  PART_TOO_LONG: 'ADDRESS_PART_TOO_LONG',
  /** A value outside a fixed list. */
  OPTION_UNKNOWN: 'ADDRESS_OPTION_UNKNOWN',
} as const;

/** The longest a part may be: room for a street line, not for a letter. */
export const addressPartMaxLength = (part: AddressPart): number =>
  part === 'line1' || part === 'line2' ? 200 : 100;

/** The parts a format shows, in print order. */
export const addressParts = (format: AddressFormat): AddressPartDef[] =>
  format.lines.flat();

/**
 * Checks an address against its country's format and returns it as stored:
 * each part trimmed, empty parts left out. An address with nothing filled is
 * null: there is no address. Errors name the part, never its value, because
 * an address is personal data.
 */
export const parseAddress = (
  format: AddressFormat,
  input: unknown,
): Result<Address | null> => {
  if (input === null || input === undefined) return ok(null);
  if (typeof input !== 'object' || Array.isArray(input)) {
    return err(
      new DomainError(ADDRESS_ERRORS.INVALID, 'An address is a set of parts.', {
        kind: 'validation',
      }),
    );
  }
  const shown = new Map(
    addressParts(format).map((definition) => [definition.part, definition]),
  );
  const refuse = (code: string, message: string, part: string) =>
    err(
      new DomainError(code, message, {
        kind: 'validation',
        details: { part },
      }),
    );

  const address: Address = {};
  for (const [part, value] of Object.entries(input)) {
    const definition = shown.get(part as AddressPart);
    if (!definition) {
      return refuse(
        ADDRESS_ERRORS.PART_UNKNOWN,
        "This country's addresses have no such part.",
        part,
      );
    }
    if (value === null || value === undefined) continue;
    if (typeof value !== 'string') {
      return refuse(
        ADDRESS_ERRORS.INVALID,
        'Each part of an address is text.',
        part,
      );
    }
    const trimmed = value.trim();
    if (trimmed === '') continue;
    if (trimmed.length > addressPartMaxLength(definition.part)) {
      return refuse(
        ADDRESS_ERRORS.PART_TOO_LONG,
        'This part of the address is too long.',
        part,
      );
    }
    if (
      definition.options &&
      !definition.options.some((option) => option.key === trimmed)
    ) {
      return refuse(
        ADDRESS_ERRORS.OPTION_UNKNOWN,
        'Choose this part of the address from its list.',
        part,
      );
    }
    address[definition.part] = trimmed;
  }

  if (Object.keys(address).length === 0) return ok(null);
  for (const definition of shown.values()) {
    if (definition.required && address[definition.part] === undefined) {
      return refuse(
        ADDRESS_ERRORS.PART_REQUIRED,
        'This part of the address is required.',
        definition.part,
      );
    }
  }
  return ok(address);
};

/**
 * The address as printed: one string per line of the format, the parts of a
 * line joined by a comma, empty lines left out. A listed value prints its
 * label; a prefix comes before its value ("B.P. 1234").
 */
export const addressLines = (
  format: AddressFormat,
  address: Address,
  locale: Locale,
): string[] =>
  format.lines
    .map((line) =>
      line
        .map((definition) => {
          const value = address[definition.part];
          if (value === undefined) return '';
          const option = definition.options?.find(
            (candidate) => candidate.key === value,
          );
          const shown = option ? localize(option.label, locale) : value;
          return definition.prefix
            ? `${localize(definition.prefix, locale)} ${shown}`
            : shown;
        })
        .filter((part) => part !== '')
        .join(', '),
    )
    .filter((line) => line !== '');

/**
 * For an address in a country without a pack: a contact abroad. Every part
 * is shown as free text, and none is required, because the format of every
 * other country is not known here.
 */
export const GENERIC_ADDRESS_FORMAT: AddressFormat = {
  lines: [
    [
      {
        part: 'line1',
        label: localizedText('Address line 1', "Ligne d'adresse 1"),
        required: false,
      },
    ],
    [
      {
        part: 'line2',
        label: localizedText('Address line 2', "Ligne d'adresse 2"),
        required: false,
      },
    ],
    [
      {
        part: 'area',
        label: localizedText('District', 'Quartier'),
        required: false,
      },
    ],
    [
      {
        part: 'postalCode',
        label: localizedText('Postal code', 'Code postal'),
        required: false,
      },
      { part: 'city', label: localizedText('City', 'Ville'), required: false },
    ],
    [
      {
        part: 'region',
        label: localizedText('Region or state', 'Région ou État'),
        required: false,
      },
    ],
    [
      {
        part: 'poBox',
        label: localizedText('P.O. Box', 'Boîte postale'),
        required: false,
        prefix: localizedText('P.O. Box', 'B.P.'),
      },
    ],
  ],
};

/**
 * What is wrong with a format, for the pack checks: no lines, a part that
 * does not exist or is shown twice, labels without English and French, an
 * empty or malformed list.
 */
export const findAddressFormatIssues = (format: AddressFormat): string[] => {
  const issues: string[] = [];
  const lines = format?.lines ?? [];
  if (lines.length === 0) issues.push('needs at least one line');
  const seen = new Set<string>();
  for (const line of lines) {
    if (line.length === 0) issues.push('has an empty line');
    for (const definition of line) {
      const part = String(definition.part);
      if (!(ADDRESS_PARTS as readonly string[]).includes(part)) {
        issues.push(`"${part}" is not an address part`);
        continue;
      }
      if (seen.has(part)) issues.push(`"${part}" is shown twice`);
      seen.add(part);
      if (!parseLocalizedText(definition.label).ok) {
        issues.push(`"${part}" needs "en" and "fr" labels`);
      }
      if (
        definition.prefix !== undefined &&
        !parseLocalizedText(definition.prefix).ok
      ) {
        issues.push(`"${part}" needs an "en" and "fr" prefix`);
      }
      if (definition.options !== undefined) {
        if (definition.options.length === 0) {
          issues.push(`"${part}" has an empty list`);
        }
        const keys = definition.options.map((option) => option.key);
        for (const key of keys) {
          if (!/^[a-z][a-z0-9_]*$/.test(key)) {
            issues.push(`"${part}" option "${key}" is not a valid key`);
          }
        }
        if (new Set(keys).size !== keys.length) {
          issues.push(`"${part}" lists an option twice`);
        }
        for (const option of definition.options) {
          if (!parseLocalizedText(option.label).ok) {
            issues.push(
              `"${part}" option "${option.key}" needs "en" and "fr" labels`,
            );
          }
        }
      }
    }
  }
  if (!seen.has('line1') && !seen.has('poBox')) {
    issues.push('shows neither a street line nor a P.O. box');
  }
  return issues;
};
