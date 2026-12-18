import { parseEmailAddress } from '@hk/core/comms/domain';
import {
  ADDRESS_PARTS,
  GENERIC_ADDRESS_FORMAT,
  isIsoCountryCode,
  parseAddress,
  type Address,
  type AddressFormat,
} from '@hk/country-packs/kernel';
import {
  DomainError,
  err,
  isDomainError,
  ok,
  parseLocalDate,
  type Result,
} from '@hk/platform/universal';
import { accountsFor, type AuxiliaryAccount } from './auxiliary';
import { CONTACT_ROLES, type ContactRole } from './roles';
import { CONTACT_ERRORS } from './errors';
import { parseContactPhone } from './phone';

/**
 * A contact: someone the business deals with. One record, many roles: the
 * same shop can be a customer and a supplier, and a person can also be an
 * employee, whose employment is kept by the HR product.
 *
 * Contacts are created and edited on devices that may be offline. When the
 * same contact is edited on two devices, each field keeps the edit made
 * last on its device's clock (plan 6.3). So every field carries the time
 * of its last change.
 *
 * A contact holds personal data: phone numbers, email addresses, ID
 * document numbers. An error names the field and the reason, never the
 * value.
 *
 * A contact is in a country, the business's unless it says otherwise
 * (ADR 0114, ADR 0116). Its address is written the way that country writes
 * one, and a phone number typed without its code is read as that country's.
 */

export const CONTACT_KINDS = ['person', 'organisation'] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];

export const CONTACT_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];

export const CONTACT_RULES = {
  nameMaxLength: 200,
  maxPhones: 5,
  phoneLabelMaxLength: 40,
  maxEmails: 5,
  attentionMaxLength: 200,
  notesMaxLength: 2000,
  maxTaxIds: 5,
  taxIdMaxLength: 50,
  documentNumberMaxLength: 50,
  maxDocumentFiles: 10,
} as const;

export interface ContactPhone {
  /** E.164: "+237677234512". */
  number: string;
  /** "Shop", "Home". */
  label: string | null;
  /** Whether messages may go to this number on WhatsApp. */
  whatsapp: boolean;
}

/** A registration number of an organisation: a tax number, a trade register entry. */
export interface ContactTaxId {
  /** What the number is, as the country's pack names it: "niu", "trn". */
  key: string;
  value: string;
}

/** The identity document of a person: "know your customer". */
export interface ContactKyc {
  /** As the country's pack names it: "national_id", "passport". */
  documentType: string;
  documentNumber: string;
  issuedOn: string | null;
  expiresOn: string | null;
  /** Scans of the document, kept by core/files. */
  documentFileIds: string[];
  /** A photo of the person, kept by core/files. */
  photoFileId: string | null;
}

/** What a contact holds, every part of which can be edited. */
export interface ContactFields {
  kind: ContactKind;
  name: string;
  roles: ContactRole[];
  phones: ContactPhone[];
  emails: string[];
  /** ISO 3166-1 alpha-2: any country, with a pack or without. */
  country: string;
  /** In the parts the country's format shows; null when there is none. */
  address: Address | null;
  /** The person a document for this contact is addressed to: "Attn: Accounts". */
  attention: string | null;
  taxIds: ContactTaxId[];
  notes: string | null;
  kyc: ContactKyc | null;
}

export type ContactField = keyof ContactFields;

export const CONTACT_FIELDS: readonly ContactField[] = [
  'kind',
  'name',
  'roles',
  'country',
  'phones',
  'emails',
  'address',
  'attention',
  'taxIds',
  'notes',
  'kyc',
];

export interface Contact extends ContactFields {
  id: string;
  status: ContactStatus;
  /** One for each customer or supplier role it has, or has had. */
  accounts: AuxiliaryAccount[];
  /** When each field was last changed, on the clock of the device that changed it. */
  fieldTimes: Record<ContactField, string>;
  version: number;
}

/** What the business's country's pack says about contacts. */
export interface ContactRules {
  /** The business's country: a new contact's, unless it names its own. */
  country: string;
  /** The identity documents a person may show, by key. */
  documentTypes: readonly string[];
  /**
   * How a country writes an address: its pack's format, or the generic
   * one for a country without a pack.
   */
  addressFormat(country: string): AddressFormat;
}

/** The country an entry's address and phone numbers are read in. */
interface ReadIn {
  country: string;
  addressFormat: AddressFormat;
}

const invalid = (field: string, reason: string): DomainError =>
  new DomainError(CONTACT_ERRORS.FIELD_INVALID, 'A field is not valid.', {
    details: { field, reason },
  });

/** Text, trimmed and with runs of spaces made one, or null when empty. */
const text = (
  value: unknown,
  field: string,
  max: number,
): Result<string | null> => {
  if (value === null || value === undefined) return ok(null);
  if (typeof value !== 'string') return err(invalid(field, 'not_text'));
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (trimmed === '') return ok(null);
  if (trimmed.length > max) return err(invalid(field, 'too_long'));
  return ok(trimmed);
};

const dateOrNull = (value: unknown, field: string): Result<string | null> => {
  if (value === null || value === undefined || value === '') return ok(null);
  if (typeof value !== 'string') return err(invalid(field, 'date_invalid'));
  const parsed = parseLocalDate(value);
  return parsed.ok ? ok(parsed.value) : err(invalid(field, 'date_invalid'));
};

const list = (value: unknown, field: string): Result<unknown[]> => {
  if (value === null || value === undefined) return ok([]);
  return Array.isArray(value) ? ok(value) : err(invalid(field, 'not_a_list'));
};

/** The parts in one order, so that two readings of one address are the same. */
const ordered = (address: Address): Address => {
  const parts: Address = {};
  for (const part of ADDRESS_PARTS) {
    if (address[part] !== undefined) parts[part] = address[part];
  }
  return parts;
};

const fileId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9A-Za-z-]{1,64}$/.test(value);

/** A name compared without case, accents or punctuation: for finding duplicates. */
export const nameKeyOf = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const parseField: {
  [Field in ContactField]: (
    value: unknown,
    rules: ContactRules,
    readIn: ReadIn,
  ) => Result<ContactFields[Field]>;
} = {
  kind: (value) =>
    CONTACT_KINDS.includes(value as ContactKind)
      ? ok(value as ContactKind)
      : err(invalid('kind', 'unknown')),

  name: (value) => {
    const name = text(value, 'name', CONTACT_RULES.nameMaxLength);
    if (!name.ok) return name;
    if (name.value === null || nameKeyOf(name.value) === '') {
      return err(invalid('name', 'required'));
    }
    return ok(name.value);
  },

  roles: (value) => {
    const roles = list(value, 'roles');
    if (!roles.ok) return roles;
    if (
      roles.value.some((role) => !CONTACT_ROLES.includes(role as ContactRole))
    ) {
      return err(invalid('roles', 'unknown'));
    }
    const unique = [...new Set(roles.value as ContactRole[])];
    if (unique.length === 0) {
      return err(
        new DomainError(
          CONTACT_ERRORS.ROLES_REQUIRED,
          'A contact is a customer, a supplier or an employee, or more than one.',
        ),
      );
    }
    // In a fixed order, so two devices that chose the same roles agree.
    return ok(CONTACT_ROLES.filter((role) => unique.includes(role)));
  },

  country: (value) =>
    isIsoCountryCode(value) ? ok(value) : err(invalid('country', 'unknown')),

  phones: (value, _rules, readIn) => {
    const phones = list(value, 'phones');
    if (!phones.ok) return phones;
    if (phones.value.length > CONTACT_RULES.maxPhones) {
      return err(invalid('phones', 'too_many'));
    }
    const parsed: ContactPhone[] = [];
    for (const item of phones.value) {
      const raw = (item ?? {}) as Partial<Record<keyof ContactPhone, unknown>>;
      const number = parseContactPhone(raw.number, readIn.country);
      if (!number.ok) return err(invalid('phones', 'number_invalid'));
      if (parsed.some((phone) => phone.number === number.value)) {
        return err(invalid('phones', 'repeated'));
      }
      const label = text(
        raw.label,
        'phones',
        CONTACT_RULES.phoneLabelMaxLength,
      );
      if (!label.ok) return label;
      if (raw.whatsapp !== undefined && typeof raw.whatsapp !== 'boolean') {
        return err(invalid('phones', 'whatsapp_invalid'));
      }
      parsed.push({
        number: number.value,
        label: label.value,
        whatsapp: raw.whatsapp === true,
      });
    }
    return ok(parsed);
  },

  emails: (value) => {
    const emails = list(value, 'emails');
    if (!emails.ok) return emails;
    if (emails.value.length > CONTACT_RULES.maxEmails) {
      return err(invalid('emails', 'too_many'));
    }
    const parsed: string[] = [];
    for (const item of emails.value) {
      const email = parseEmailAddress(item);
      if (!email.ok) return err(invalid('emails', 'address_invalid'));
      const lower = email.value.toLowerCase();
      if (parsed.includes(lower)) return err(invalid('emails', 'repeated'));
      parsed.push(lower);
    }
    return ok(parsed);
  },

  // A refusal is the address's own: it names the part, never the value.
  address: (value, _rules, readIn) => {
    const address = parseAddress(readIn.addressFormat, value);
    if (!address.ok) return address;
    return ok(address.value === null ? null : ordered(address.value));
  },

  attention: (value) =>
    text(value, 'attention', CONTACT_RULES.attentionMaxLength),

  notes: (value) => {
    if (value === null || value === undefined) return ok(null);
    if (typeof value !== 'string') return err(invalid('notes', 'not_text'));
    const trimmed = value.trim();
    if (trimmed.length > CONTACT_RULES.notesMaxLength) {
      return err(invalid('notes', 'too_long'));
    }
    return ok(trimmed === '' ? null : trimmed);
  },

  taxIds: (value) => {
    const taxIds = list(value, 'taxIds');
    if (!taxIds.ok) return taxIds;
    if (taxIds.value.length > CONTACT_RULES.maxTaxIds) {
      return err(invalid('taxIds', 'too_many'));
    }
    const parsed: ContactTaxId[] = [];
    for (const item of taxIds.value) {
      const raw = (item ?? {}) as Partial<Record<keyof ContactTaxId, unknown>>;
      if (
        typeof raw.key !== 'string' ||
        !/^[a-z][a-z0-9_]{0,39}$/.test(raw.key)
      ) {
        return err(invalid('taxIds', 'key_invalid'));
      }
      const valueText = text(raw.value, 'taxIds', CONTACT_RULES.taxIdMaxLength);
      if (!valueText.ok) return valueText;
      if (valueText.value === null)
        return err(invalid('taxIds', 'value_required'));
      if (parsed.some((taxId) => taxId.key === raw.key)) {
        return err(invalid('taxIds', 'repeated'));
      }
      parsed.push({ key: raw.key, value: valueText.value.toUpperCase() });
    }
    return ok(parsed);
  },

  kyc: (value, rules) => {
    if (value === null || value === undefined) return ok(null);
    if (typeof value !== 'object' || Array.isArray(value)) {
      return err(invalid('kyc', 'not_an_object'));
    }
    const raw = value as Partial<Record<keyof ContactKyc, unknown>>;
    if (
      typeof raw.documentType !== 'string' ||
      !rules.documentTypes.includes(raw.documentType)
    ) {
      return err(invalid('kyc', 'document_type_unknown'));
    }
    const number = text(
      raw.documentNumber,
      'kyc',
      CONTACT_RULES.documentNumberMaxLength,
    );
    if (!number.ok) return number;
    if (number.value === null) return err(invalid('kyc', 'number_required'));
    const issuedOn = dateOrNull(raw.issuedOn, 'kyc');
    if (!issuedOn.ok) return issuedOn;
    const expiresOn = dateOrNull(raw.expiresOn, 'kyc');
    if (!expiresOn.ok) return expiresOn;
    if (
      issuedOn.value !== null &&
      expiresOn.value !== null &&
      expiresOn.value < issuedOn.value
    ) {
      return err(invalid('kyc', 'expires_before_issued'));
    }
    const files = list(raw.documentFileIds, 'kyc');
    if (!files.ok) return files;
    if (
      files.value.length > CONTACT_RULES.maxDocumentFiles ||
      !files.value.every(fileId)
    ) {
      return err(invalid('kyc', 'files_invalid'));
    }
    if (
      raw.photoFileId !== undefined &&
      raw.photoFileId !== null &&
      !fileId(raw.photoFileId)
    ) {
      return err(invalid('kyc', 'files_invalid'));
    }
    return ok({
      documentType: raw.documentType,
      documentNumber: number.value.toUpperCase(),
      issuedOn: issuedOn.value,
      expiresOn: expiresOn.value,
      documentFileIds: [...new Set(files.value as string[])],
      photoFileId: (raw.photoFileId as string | null | undefined) ?? null,
    });
  },
};

const readInCountry = (country: string, rules: ContactRules): ReadIn => ({
  country,
  addressFormat: rules.addressFormat(country),
});

/**
 * The fields of a new contact, read from what a person entered. A contact
 * that names no country is in the business's.
 */
export const parseContactFields = (
  input: unknown,
  rules: ContactRules,
): Result<ContactFields> => {
  const raw = (input ?? {}) as Partial<Record<ContactField, unknown>>;
  const country = parseField.country(
    raw.country === undefined ? rules.country : raw.country,
    rules,
    readInCountry(rules.country, rules),
  );
  if (!country.ok) return country;
  const readIn = readInCountry(country.value, rules);
  const fields: Partial<ContactFields> = {};
  for (const field of CONTACT_FIELDS) {
    const given =
      field === 'kind' && raw.kind === undefined
        ? 'person'
        : field === 'country'
          ? country.value
          : raw[field];
    const parsed = parseField[field](given, rules, readIn);
    if (!parsed.ok) return parsed;
    (fields as Record<string, unknown>)[field] = parsed.value;
  }
  return ok(fields as ContactFields);
};

/**
 * The fields an edit names, read from what a person entered. Others stay as
 * they are.
 *
 * The edit's address and phone numbers are read in the country it names,
 * or else the contact's. But when the contact's country was changed after
 * the edit was made, on another device, the edit was written for a country
 * no longer known here: its address is read in the generic format, which
 * takes any part, so that an edit made offline is not lost (ADR 0116).
 */
export const parseContactPatch = (
  input: unknown,
  rules: ContactRules,
  contact: Pick<Contact, 'country' | 'fieldTimes'>,
  occurredAt: string,
): Result<Partial<ContactFields>> => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return err(invalid('changes', 'not_an_object'));
  }
  const raw = input as Record<string, unknown>;
  let readIn: ReadIn;
  if ('country' in raw) {
    const country = parseField.country(
      raw['country'],
      rules,
      readInCountry(contact.country, rules),
    );
    if (!country.ok) return country;
    readIn = readInCountry(country.value, rules);
  } else if (occurredAt < contact.fieldTimes.country) {
    readIn = {
      country: contact.country,
      addressFormat: GENERIC_ADDRESS_FORMAT,
    };
  } else {
    readIn = readInCountry(contact.country, rules);
  }
  const patch: Partial<ContactFields> = {};
  for (const key of Object.keys(raw)) {
    if (!CONTACT_FIELDS.includes(key as ContactField)) {
      return err(invalid(key, 'unknown_field'));
    }
    const field = key as ContactField;
    const parsed = parseField[field](raw[field], rules, readIn);
    if (!parsed.ok) return parsed;
    (patch as Record<string, unknown>)[field] = parsed.value;
  }
  return ok(patch);
};

/** A new contact, with every field stamped with the time it was made. */
export const newContact = (
  id: string,
  fields: ContactFields,
  occurredAt: string,
): Contact => ({
  id,
  ...fields,
  status: 'ACTIVE',
  accounts: accountsFor(fields.roles, []),
  fieldTimes: Object.fromEntries(
    CONTACT_FIELDS.map((field) => [field, occurredAt]),
  ) as Record<ContactField, string>,
  version: 1,
});

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export interface ContactEdit {
  contact: Contact;
  /** The fields this edit changed. */
  changed: ContactField[];
  /**
   * The fields this edit named but did not change, because a later edit
   * from another device had already changed them.
   */
  overruled: ContactField[];
}

/**
 * Applies an edit made at `occurredAt` on a device. A field takes the
 * edit unless it was changed later than that: the last edit made wins,
 * whatever order the edits arrive in. A field asked to be what it already
 * is does not change.
 */
export const applyContactPatch = (
  contact: Contact,
  patch: Partial<ContactFields>,
  occurredAt: string,
): ContactEdit => {
  const next: Contact = { ...contact, fieldTimes: { ...contact.fieldTimes } };
  const changed: ContactField[] = [];
  const overruled: ContactField[] = [];
  for (const field of CONTACT_FIELDS) {
    if (!(field in patch)) continue;
    const value = patch[field];
    if (occurredAt < contact.fieldTimes[field]) {
      if (!same(value, contact[field])) overruled.push(field);
      continue;
    }
    if (same(value, contact[field])) continue;
    (next as unknown as Record<string, unknown>)[field] = value;
    next.fieldTimes[field] = occurredAt;
    changed.push(field);
  }
  // A role taken on brings its auxiliary account, waiting for its number.
  next.accounts = accountsFor(next.roles, contact.accounts);
  return { contact: changed.length > 0 ? next : contact, changed, overruled };
};

/**
 * Refuses an edit that moves a contact to another country but keeps an
 * address the new country does not write that way: a UAE address needs its
 * emirate, a Cameroonian one no postal code. The edit sends the address too,
 * in the new country's format (Henson, 2026-12-18).
 *
 * Never refused when the address was changed after the edit was made, on
 * another device: the person editing did not see that address, and an edit
 * made offline is not lost for it.
 */
export const checkAddressInCountry = (
  edit: ContactEdit,
  rules: ContactRules,
  occurredAt: string,
): Result<ContactEdit> => {
  const { contact, changed } = edit;
  if (
    !changed.includes('country') ||
    changed.includes('address') ||
    contact.address === null ||
    contact.fieldTimes.address > occurredAt
  ) {
    return ok(edit);
  }
  const fits = parseAddress(
    rules.addressFormat(contact.country),
    contact.address,
  );
  if (fits.ok) return ok(edit);
  return err(
    new DomainError(CONTACT_ERRORS.FIELD_INVALID, 'A field is not valid.', {
      details: {
        field: 'address',
        reason: 'not_in_country_format',
        part: isDomainError(fits.error)
          ? ((fits.error.details['part'] as string | undefined) ?? null)
          : null,
      },
    }),
  );
};

/** Why a contact may be the same as one being entered. */
export type DuplicateReason = 'phone' | 'email' | 'tax_id' | 'name';

export interface PossibleDuplicate {
  contactId: string;
  reasons: DuplicateReason[];
}

/**
 * The contacts that may be the one being entered: a phone number, an email
 * address or a registration number they share, or a name that reads the
 * same. A match is never a refusal: the person decides (ADR 0033).
 */
export const findPossibleDuplicates = (
  contacts: readonly Contact[],
  fields: Pick<ContactFields, 'name' | 'phones' | 'emails' | 'taxIds'>,
  options: { exceptId?: string } = {},
): PossibleDuplicate[] => {
  const numbers = new Set(fields.phones.map((phone) => phone.number));
  const emails = new Set(fields.emails);
  const taxIds = new Set(
    fields.taxIds.map((taxId) => `${taxId.key}:${taxId.value}`),
  );
  const nameKey = nameKeyOf(fields.name);
  const found: PossibleDuplicate[] = [];
  for (const contact of contacts) {
    if (contact.id === options.exceptId) continue;
    const reasons: DuplicateReason[] = [];
    if (contact.phones.some((phone) => numbers.has(phone.number))) {
      reasons.push('phone');
    }
    if (contact.emails.some((email) => emails.has(email)))
      reasons.push('email');
    if (
      contact.taxIds.some((taxId) => taxIds.has(`${taxId.key}:${taxId.value}`))
    ) {
      reasons.push('tax_id');
    }
    if (nameKey !== '' && nameKeyOf(contact.name) === nameKey) {
      reasons.push('name');
    }
    if (reasons.length > 0) found.push({ contactId: contact.id, reasons });
  }
  return found;
};
