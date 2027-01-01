import { z } from 'zod';

/**
 * A business itself (ADR 0024, ADR 0099), under /business, a prefix of the
 * `business` kind: which one is said as for every other request in a
 * business.
 *
 * Every member may see it. Changing it needs `business:update`, and its
 * legal details a step-up as well. The country and the currency never
 * change; the time zone, the fiscal year and the accounting basis only
 * while it is being set up.
 */
export const BUSINESS_PREFIX = '/business';

/**
 * What each country asks of a business, under /countries, a prefix of the
 * `account` kind: it is needed before there is a business.
 */
export const COUNTRIES_PREFIX = '/countries';

export const CORE_BUSINESS_ROUTES = {
  /** GET: the business. PATCH: its everyday details. */
  business: '/business',
  /** PATCH: what is printed on its invoices and used for tax, after a step-up. */
  legalDetails: '/business/legal-details',
  /**
   * GET: how to reach it and where to find it (ADR 0115). PATCH: changes
   * them, with `business:update`.
   */
  details: '/business/details',
  /**
   * GET: what the person may do in it, as their membership stands now
   * (ADR 0135): for an app to hide what they cannot use. Every member.
   */
  access: '/business/access',
  /**
   * PUT: what the person does in the business, for Home to be arranged
   * around (ADR 0140). Their own; it grants nothing. Every member.
   */
  homeFocus: '/business/home-focus',
} as const;

export const CORE_COUNTRY_ROUTES = { countries: '/countries' } as const;

/**
 * What a person can say they do in a business, at onboarding or later, for
 * Home to be arranged around (ADR 0140). It grants and limits nothing.
 */
export const HOME_FOCUSES = [
  'owner',
  'accountant',
  'manager',
  'other',
] as const;
export type HomeFocusKey = (typeof HOME_FOCUSES)[number];

const text = (max: number) => z.string().max(max);

/**
 * A person's place in a business. A help to the app only: every route still
 * checks for itself.
 */
export const myAccess = z.object({
  businessId: z.uuid(),
  isOwner: z.boolean(),
  /** The built-in role ("owner", "cashier" …), or null for one the business made. */
  roleKey: z.string().nullable(),
  /**
   * What they may do: "invoices:issue". What their role grants, less what
   * belongs to a product the business does not have.
   */
  permissions: z.array(z.string()),
  /** The branches they may work in, or null for every branch. */
  branchIds: z.array(z.uuid()).nullable(),
  /** What their Home is arranged around, or null until they say (ADR 0140). */
  homeFocus: z.enum(HOME_FOCUSES).nullable(),
});
export type MyAccess = z.infer<typeof myAccess>;

export const homeFocusRequest = z.strictObject({
  focus: z.enum(HOME_FOCUSES),
});
export type HomeFocusRequest = z.infer<typeof homeFocusRequest>;

/** A request to change something says at least one thing to change. */
const saysSomething = (value: object): boolean =>
  Object.values(value).some((field) => field !== undefined);

const NOTHING = 'nothing to change';

/** Only what is given changes. */
export const updateBusinessRequest = z
  .strictObject({
    /** The name it trades under. */
    name: text(200).min(1).optional(),
    timeZone: text(100).min(1).optional(),
    fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
    accountingBasis: z.enum(['accrual', 'cash']).optional(),
  })
  .refine(saysSomething, NOTHING);
export type UpdateBusinessRequest = z.infer<typeof updateBusinessRequest>;

/** The registration details of a business, by the country's keys. */
export const registrationDetails = z
  .record(text(50), text(200))
  .refine((value) => Object.keys(value).length <= 20, 'too many');

/** Only what is given changes. */
export const changeLegalDetailsRequest = z
  .strictObject({
    /** Null takes it away. */
    legalName: text(300).nullable().optional(),
    /** One of the country's: "sarl". */
    legalForm: text(50).min(1).optional(),
    /** Every detail, as it is to be: one left out is taken away. */
    registration: registrationDetails.optional(),
  })
  .refine(saysSomething, NOTHING);
export type ChangeLegalDetailsRequest = z.infer<
  typeof changeLegalDetailsRequest
>;

export const businessView = z.object({
  id: z.uuid(),
  name: z.string(),
  legalName: z.string().nullable(),
  legalForm: z.string(),
  /** ISO 3166-1 alpha-2. */
  country: z.string(),
  /** ISO 4217. */
  currency: z.string(),
  /** IANA. */
  timeZone: z.string(),
  fiscalYearStartMonth: z.number().int(),
  accountingBasis: z.enum(['accrual', 'cash']),
  registration: z.record(z.string(), z.string()),
  /** ID numbers the business has and this person is not shown, by key. */
  hiddenFields: z.array(z.string()),
  /**
   * The required registration fields it has not filled in yet, by key: the
   * ones it could start without, asked for before its first invoice
   * (ADR 0139).
   */
  registrationMissing: z.array(z.string()),
  status: z.enum(['SETUP', 'ACTIVE']),
  /** ISO 8601. */
  createdAt: z.string(),
});
export type BusinessView = z.infer<typeof businessView>;

/** In each language HK has the words in. */
const words = z.object({
  en: z.string(),
  fr: z.string(),
  ar: z.string().optional(),
});

export const countryRequirements = z.object({
  /** ISO 3166-1 alpha-2. */
  code: z.string(),
  name: words,
  /** The default first. */
  currencies: z.array(z.string()),
  /** The default first. */
  timeZones: z.array(z.string()),
  /** The usual one. */
  fiscalYearStartMonth: z.number().int(),
  legalForms: z.array(z.object({ key: z.string(), name: words })),
  /** In the order to ask for them. */
  registrationFields: z.array(
    z.object({
      key: z.string(),
      label: words,
      required: z.boolean(),
      /**
       * When a required field must be there: to start the business, or
       * before its first invoice, so that it can wait (ADR 0139).
       */
      requiredFrom: z.enum(['start', 'first_invoice']),
      kind: z.enum(['text', 'select']),
      /** The choices of a select field; empty for a text one. */
      options: z.array(z.object({ key: z.string(), label: words })),
      /** An ID number: hide it on screen. */
      sensitive: z.boolean(),
    }),
  ),
  /** How an address is written there (ADR 0114). */
  addressFormat: z.object({
    /** In print order; the parts of a line are printed side by side. */
    lines: z.array(
      z.array(
        z.object({
          /** line1, line2, area, city, region, postalCode or poBox. */
          part: z.string(),
          label: words,
          required: z.boolean(),
          /** A fixed list to choose from; empty for free text. */
          options: z.array(z.object({ key: z.string(), label: words })),
          /** Printed before the value: "P.O. Box". */
          prefix: words.nullable(),
        }),
      ),
    ),
    /** Parts a screen starts from a registration field, by the field's key. */
    prefill: z.record(z.string(), z.string()),
  }),
});
export type CountryRequirements = z.infer<typeof countryRequirements>;

export const countries = z.object({
  countries: z.array(countryRequirements),
});
export type Countries = z.infer<typeof countries>;

// ── Details: how to reach the business and its branches (ADR 0115) ──────────

/**
 * An address, by part: line1, line2, area, city, region, postalCode, poBox.
 * Which parts a country takes, and which it requires, is its addressFormat
 * in /countries; the server checks.
 */
export const addressInput = z
  .record(text(20), text(300))
  .refine((value) => Object.keys(value).length <= 10, 'too many parts');

const period = z.strictObject({
  /** "08:00", in the business's time zone. */
  opens: text(5),
  /** "17:30"; "24:00" for midnight. A period does not run past midnight. */
  closes: text(5),
});

/** By day, Monday first: mon to sun. A day left out is a day closed. */
export const openingHours = z.partialRecord(
  z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']),
  z.array(period).max(10),
);

/**
 * Only what is given changes; null clears a field, so the business's
 * default (or, for a branch, the business's own) shows through.
 */
const detailsFields = {
  address: addressInput.nullable().optional(),
  /** With its country code, or the local way for the business's country. */
  phone: text(40).nullable().optional(),
  hours: openingHours.nullable().optional(),
};

export const changeBusinessDetailsRequest = z
  .strictObject({
    ...detailsFields,
    email: text(254).nullable().optional(),
    /** "example.com" is taken as https. */
    website: text(200).nullable().optional(),
  })
  .refine(saysSomething, NOTHING);
export type ChangeBusinessDetailsRequest = z.infer<
  typeof changeBusinessDetailsRequest
>;

/** A branch has its own address, phone and hours; email and website are the business's. */
export const changeBranchDetailsRequest = z
  .strictObject(detailsFields)
  .refine(saysSomething, NOTHING);
export type ChangeBranchDetailsRequest = z.infer<
  typeof changeBranchDetailsRequest
>;

const source = z.enum(['default', 'business', 'branch']);

export const detailsView = z.object({
  values: z.object({
    address: z.record(z.string(), z.string()).nullable(),
    /** E.164. */
    phone: z.string().nullable(),
    email: z.string().nullable(),
    website: z.string().nullable(),
    hours: z
      .partialRecord(
        z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']),
        z.array(z.object({ opens: z.string(), closes: z.string() })),
      )
      .nullable(),
  }),
  /** Where each value came from: nothing set, the business, or the branch. */
  sources: z.object({
    address: source,
    phone: source,
    email: source,
    website: source,
    hours: source,
  }),
  /**
   * When no address applies yet, the one a screen starts from, taken from
   * the legal details (the UAE's emirate). Nothing is stored until saved.
   */
  addressPrefill: z.record(z.string(), z.string()).nullable(),
});
export type DetailsView = z.infer<typeof detailsView>;
