import { z } from 'zod';
import { addressInput } from './business';

/**
 * The business's contacts (ADR 0033, ADR 0107), under /contacts, a prefix
 * of the `business` kind: customers, suppliers, employees, any of them
 * together. Every business has them.
 *
 * A contact holds personal data. A refusal names the field and the reason,
 * never the value. Without `contacts:kyc` a contact comes without its
 * identity document, and `kycHidden` says so.
 *
 * The shapes here say what a field is. Core judges the rest: a phone
 * number of the contact's country, an address written the way that country
 * writes one, an identity document the business's pack knows (ADR 0116).
 */
export const CONTACTS_PREFIX = '/contacts';

export const CORE_CONTACT_ROUTES = {
  /**
   * GET: the contacts, by name, a page at a time. `contacts:view`. POST:
   * a new one, under an id the app made, so that sending it twice makes
   * one. `contacts:create`.
   */
  contacts: '/contacts',
  /** GET: one. `contacts:view`. PATCH: the fields sent. `contacts:update`. */
  contact: '/contacts/:contactId',
  /**
   * POST: the contacts the one being entered may be, never a refusal.
   * `contacts:view`. A POST, so that phone numbers stay out of addresses.
   */
  duplicates: '/contacts/duplicates',
  /** POST. `contacts:archive`. */
  archive: '/contacts/:contactId/archive',
  /** POST. `contacts:archive`. */
  restore: '/contacts/:contactId/restore',
  /**
   * PUT: the collective account one of its accounts sits under, or null
   * for its role's. `contacts:configure`.
   */
  collective: '/contacts/:contactId/accounts/:role/collective',
  /** POST: what it owed, or was owed, before HK. `contacts:opening_balance`. */
  openingBalance: '/contacts/:contactId/opening-balance',
  /** GET: how accounts are numbered, by role. `contacts:view`. */
  numbering: '/contacts/numbering',
  /** PUT: a role's prefix, or null for the default. `contacts:configure`. */
  numberingRole: '/contacts/numbering/:role',
  /**
   * GET: the bytes of a scan or photo of the contact's identity document
   * (ADR 0112): one its KYC names. `contacts:view` and `contacts:kyc`.
   */
  kycFile: '/contacts/:contactId/kyc/files/:fileId',
} as const;

const id = z.uuid();
const nullableText = (max: number) => z.string().max(max).nullable();
const date = z.iso.date();
/** "2026-03-20T09:15:00.000Z": when the app made the change, on its clock. */
const occurredAt = z.iso.datetime();

export const contactKind = z.enum(['person', 'organisation']);
export const contactRole = z.enum(['customer', 'supplier', 'employee']);
/** The roles that carry an account in the books. */
export const contactAccountRole = z.enum(['customer', 'supplier']);
export const contactStatus = z.enum(['ACTIVE', 'ARCHIVED']);

const phone = z.strictObject({
  /** As typed, or E.164: "+237677234512". */
  number: z.string().min(1).max(30),
  label: nullableText(40),
  whatsapp: z.boolean(),
});

const taxId = z.strictObject({
  /** As the country's pack names it: "niu", "trn". */
  key: z.string().min(1).max(40),
  value: z.string().min(1).max(50),
});

const kyc = z.strictObject({
  /** As the country's pack names it: "national_id", "passport". */
  documentType: z.string().min(1).max(40),
  documentNumber: z.string().min(1).max(50),
  issuedOn: date.nullable(),
  expiresOn: date.nullable(),
  documentFileIds: z.array(z.string().min(1).max(64)).max(10),
  photoFileId: z.string().min(1).max(64).nullable(),
});

const fields = {
  kind: contactKind,
  name: z.string().min(1).max(200),
  roles: z.array(contactRole).min(1).max(3),
  phones: z.array(phone).max(5),
  emails: z.array(z.string().min(3).max(254)).max(5),
  /** ISO 3166-1 alpha-2. A new contact without one is in the business's country. */
  country: z.string().regex(/^[A-Z]{2}$/),
  /**
   * By part: line1, line2, area, city, region, postalCode, poBox. The
   * country's format says which it shows (GET /countries).
   */
  address: addressInput.nullable(),
  /** The person a document is addressed to. */
  attention: nullableText(200),
  taxIds: z.array(taxId).max(5),
  notes: nullableText(2000),
  kyc: kyc.nullable(),
};

/** What a new contact holds. Lists and text left out are empty. */
export const contactFields = z.strictObject({
  kind: fields.kind,
  name: fields.name,
  roles: fields.roles,
  phones: fields.phones.optional(),
  emails: fields.emails.optional(),
  country: fields.country.optional(),
  address: fields.address.optional(),
  attention: fields.attention.optional(),
  taxIds: fields.taxIds.optional(),
  notes: fields.notes.optional(),
  kyc: fields.kyc.optional(),
});
export type ContactFieldsInput = z.infer<typeof contactFields>;

export const createContactRequest = z.strictObject({
  contactId: id,
  fields: contactFields,
  /** When it was made, on the app's clock. The server's time when left out. */
  occurredAt: occurredAt.optional(),
});
export type CreateContactRequest = z.infer<typeof createContactRequest>;

export const updateContactRequest = z.strictObject({
  /** Only the fields to change. A list is replaced whole. */
  changes: z
    .strictObject({
      kind: fields.kind.optional(),
      name: fields.name.optional(),
      roles: fields.roles.optional(),
      phones: fields.phones.optional(),
      emails: fields.emails.optional(),
      country: fields.country.optional(),
      address: fields.address.optional(),
      attention: fields.attention.optional(),
      taxIds: fields.taxIds.optional(),
      notes: fields.notes.optional(),
      kyc: fields.kyc.optional(),
    })
    .refine((changes) => Object.keys(changes).length > 0, {
      message: 'Change at least one field.',
    }),
  /**
   * When it was changed, on the app's clock. Each field keeps the edit
   * made last; the server's time when left out.
   */
  occurredAt: occurredAt.optional(),
});
export type UpdateContactRequest = z.infer<typeof updateContactRequest>;

export const contactField = z.enum([
  'kind',
  'name',
  'roles',
  'phones',
  'country',
  'emails',
  'address',
  'attention',
  'taxIds',
  'notes',
  'kyc',
]);

export const contactView = z.strictObject({
  id,
  status: contactStatus,
  kind: contactKind,
  name: z.string(),
  roles: z.array(contactRole),
  phones: z.array(phone),
  emails: z.array(z.string()),
  country: z.string(),
  address: z.record(z.string(), z.string()).nullable(),
  attention: z.string().nullable(),
  taxIds: z.array(taxId),
  notes: z.string().nullable(),
  /** Null when there is none, or when `kycHidden`. */
  kyc: kyc.nullable(),
  /** True when the person may not see identity documents (`contacts:kyc`). */
  kycHidden: z.boolean(),
  /** One for each customer or supplier role it has, or has had. */
  accounts: z.array(
    z.strictObject({
      role: contactAccountRole,
      /** "4111-00042". */
      number: z.string().nullable(),
      /** Null: the account holding the role's posting role. */
      collectiveAccountId: id.nullable(),
    }),
  ),
  version: z.number().int(),
});
export type ContactView = z.infer<typeof contactView>;

export const contactUpdated = z.strictObject({
  contact: contactView,
  changed: z.array(contactField),
  /** Fields a later edit, by its time, had already changed: this one lost them. */
  overruled: z.array(contactField),
});
export type ContactUpdated = z.infer<typeof contactUpdated>;

/** The page after a contact: an opaque mark, as `next` gives it. */
const cursor = z
  .string()
  .max(400)
  .regex(/^[A-Za-z0-9_-]+$/);

export const listContactsQuery = z.strictObject({
  /** ACTIVE when left out. */
  status: contactStatus.optional(),
  role: contactRole.optional(),
  /** Part of a name, as it reads without case, accents or punctuation. */
  search: z.string().min(1).max(100).optional(),
  after: cursor.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListContactsQuery = z.infer<typeof listContactsQuery>;

export const contactPage = z.strictObject({
  contacts: z.array(contactView),
  /** Gives the next page as `after`; null on the last one. */
  next: cursor.nullable(),
});
export type ContactPage = z.infer<typeof contactPage>;

export const findDuplicatesRequest = z.strictObject({
  fields: z.strictObject({
    name: fields.name.optional(),
    /** The country local phone numbers are read in; the business's when left out. */
    country: fields.country.optional(),
    phones: fields.phones.optional(),
    emails: fields.emails.optional(),
    taxIds: fields.taxIds.optional(),
  }),
  /** The contact being edited, which is not its own duplicate. */
  exceptId: id.optional(),
});
export type FindDuplicatesRequest = z.infer<typeof findDuplicatesRequest>;

export const duplicateList = z.strictObject({
  duplicates: z.array(
    z.strictObject({
      contactId: id,
      reasons: z.array(z.enum(['phone', 'email', 'tax_id', 'name'])),
    }),
  ),
});
export type DuplicateList = z.infer<typeof duplicateList>;

export const setCollectiveRequest = z.strictObject({
  collectiveAccountId: id.nullable(),
});
export type SetCollectiveRequest = z.infer<typeof setCollectiveRequest>;

export const contactOpeningBalanceRequest = z.strictObject({
  role: contactAccountRole,
  /** Above zero, in the currency of the books: "125000". */
  amount: z
    .string()
    .max(40)
    .regex(/^\d+(\.\d+)?$/),
  /** owed_to_us: a customer's debt. owed_by_us: what is owed to a supplier. */
  side: z.enum(['owed_to_us', 'owed_by_us']),
  /** The equity account it is set against: capital, retained earnings. */
  offsetAccountId: id,
  branchId: id,
  /** The business's today when left out. */
  asOf: date.optional(),
});
export type ContactOpeningBalanceRequest = z.infer<
  typeof contactOpeningBalanceRequest
>;

export const contactOpeningBalancePosted = z.strictObject({
  journalNumber: z.string(),
  /** True when it had been recorded already, the same: nothing more was posted. */
  replayed: z.boolean(),
});
export type ContactOpeningBalancePosted = z.infer<
  typeof contactOpeningBalancePosted
>;

const numbering = z.strictObject({
  role: contactAccountRole,
  /** The business's own prefix, or null for the default. */
  prefix: z.string().nullable(),
  /** What the next account number starts with: the prefix, or the collective account's code. */
  effectivePrefix: z.string().nullable(),
});

export const accountNumberingList = z.strictObject({
  numbering: z.array(numbering),
});
export type AccountNumberingList = z.infer<typeof accountNumberingList>;

export const accountNumberingView = numbering;
export type AccountNumberingView = z.infer<typeof accountNumberingView>;

export const setAccountPrefixRequest = z.strictObject({
  /** Letters and digits, up to 12. Null returns to the default. Numbers given stay. */
  prefix: z.string().max(12).nullable(),
});
export type SetAccountPrefixRequest = z.infer<typeof setAccountPrefixRequest>;
