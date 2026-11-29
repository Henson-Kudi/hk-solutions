import { parseEmailAddress } from '@hk/core/comms/domain';
import type { CountryCode } from '@hk/country-packs/kernel';
import {
  DomainError,
  err,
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
  addressMaxLength: 300,
  cityMaxLength: 100,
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
  address: string | null;
  city: string | null;
  taxIds: ContactTaxId[];
  notes: string | null;
  kyc: ContactKyc | null;
}

export type ContactField = keyof ContactFields;

export const CONTACT_FIELDS: readonly ContactField[] = [
  'kind',
  'name',
  'roles',
  'phones',
  'emails',
  'address',
  'city',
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

/** What the country's pack says about contacts. */
export interface ContactRules {
  /** The country a phone number typed without its code belongs to. */
  phoneRegion: CountryCode;
  /** The identity documents a person may show, by key. */
  documentTypes: readonly string[];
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

  phones: (value, rules) => {
    const phones = list(value, 'phones');
    if (!phones.ok) return phones;
    if (phones.value.length > CONTACT_RULES.maxPhones) {
      return err(invalid('phones', 'too_many'));
    }
    const parsed: ContactPhone[] = [];
    for (const item of phones.value) {
      const raw = (item ?? {}) as Partial<Record<keyof ContactPhone, unknown>>;
      const number = parseContactPhone(raw.number, rules.phoneRegion);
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

  address: (value) => text(value, 'address', CONTACT_RULES.addressMaxLength),
  city: (value) => text(value, 'city', CONTACT_RULES.cityMaxLength),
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

/** The fields of a new contact, read from what a person entered. */
export const parseContactFields = (
  input: unknown,
  rules: ContactRules,
): Result<ContactFields> => {
  const raw = (input ?? {}) as Partial<Record<ContactField, unknown>>;
  const fields: Partial<ContactFields> = {};
  for (const field of CONTACT_FIELDS) {
    const parsed = parseField[field](
      field === 'kind' && raw.kind === undefined ? 'person' : raw[field],
      rules,
    );
    if (!parsed.ok) return parsed;
    (fields as Record<string, unknown>)[field] = parsed.value;
  }
  return ok(fields as ContactFields);
};

/** The fields an edit names, read from what a person entered. Others stay as they are. */
export const parseContactPatch = (
  input: unknown,
  rules: ContactRules,
): Result<Partial<ContactFields>> => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return err(invalid('changes', 'not_an_object'));
  }
  const raw = input as Record<string, unknown>;
  const patch: Partial<ContactFields> = {};
  for (const key of Object.keys(raw)) {
    if (!CONTACT_FIELDS.includes(key as ContactField)) {
      return err(invalid(key, 'unknown_field'));
    }
    const field = key as ContactField;
    const parsed = parseField[field](raw[field], rules);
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
