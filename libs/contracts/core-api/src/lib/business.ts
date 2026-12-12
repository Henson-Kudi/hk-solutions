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
} as const;

export const CORE_COUNTRY_ROUTES = { countries: '/countries' } as const;

const text = (max: number) => z.string().max(max);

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
      kind: z.enum(['text', 'select']),
      /** The choices of a select field; empty for a text one. */
      options: z.array(z.object({ key: z.string(), label: words })),
      /** An ID number: hide it on screen. */
      sensitive: z.boolean(),
    }),
  ),
});
export type CountryRequirements = z.infer<typeof countryRequirements>;

export const countries = z.object({
  countries: z.array(countryRequirements),
});
export type Countries = z.infer<typeof countries>;
