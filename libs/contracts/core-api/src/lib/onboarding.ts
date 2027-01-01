import { PRODUCT_KEYS } from '@hk/contracts/product-manifest';
import { z } from 'zod';

/**
 * Setting a business up (ADR 0055, ADR 0098). It starts with
 * `POST /me/businesses` (CORE_ME_ROUTES.businesses): a person creates a
 * business, in no business yet. The rest is under /onboarding, a prefix of
 * the `business` kind, and is the owner's alone to do.
 *
 * A step can be asked for again: it does what is missing, and keeps what
 * is there.
 */
export const ONBOARDING_PREFIX = '/onboarding';

export const CORE_ONBOARDING_ROUTES = {
  /** GET: what is done, and what is next. */
  progress: '/onboarding',
  /** POST: its chart of accounts and its first fiscal year. */
  books: '/onboarding/books',
  /** POST: its products, and with them its trials. */
  products: '/onboarding/products',
} as const;

const text = (max: number) => z.string().max(max);

/**
 * What a person fills in. Its rules are the country's, so core checks them
 * with a code of its own; here only the shape is. What is left out takes
 * the country's default.
 */
export const startBusinessRequest = z.strictObject({
  /** ISO 3166-1 alpha-2: "CM". It never changes. */
  country: z.string().length(2),
  name: text(200).min(1),
  legalName: text(300).nullable().optional(),
  /** One of the country's: "sarl". */
  legalForm: text(50).min(1),
  /** The country's registration numbers, by key: "niu", "rccm". */
  registration: z
    .record(text(50), text(200))
    .refine((value) => Object.keys(value).length <= 20, 'too many')
    .optional(),
  currency: z.string().length(3).optional(),
  timeZone: text(100).optional(),
  fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
  accountingBasis: z.enum(['accrual', 'cash']).optional(),
  /** An account the person owns, to add it to. Left out: a new one. */
  tenantId: z.uuid().optional(),
  /** "Main" when left out. */
  mainBranchName: text(200).min(1).optional(),
});
export type StartBusinessRequest = z.infer<typeof startBusinessRequest>;

/**
 * How large an imported chart may be. The request it travels in is limited
 * to 100 kB as every request to core is: bytes, and an accented letter is
 * two, so a file close to this may be refused (413) all the same.
 */
export const IMPORTED_CHART_MAX_LENGTH = 90_000;

export const setUpBooksRequest = z.strictObject({
  chart: z.discriminatedUnion('from', [
    /** The country's own chart. */
    z.strictObject({ from: z.literal('template') }),
    /** A CSV file, and which of its accounts plays each role. */
    z.strictObject({
      from: z.literal('import'),
      csv: text(IMPORTED_CHART_MAX_LENGTH).min(1),
      roleMapping: z.record(text(100), text(100)).optional(),
    }),
  ]),
});
export type SetUpBooksRequest = z.infer<typeof setUpBooksRequest>;

export const chooseProductsRequest = z.strictObject({
  products: z.array(z.enum(PRODUCT_KEYS)).min(1).max(PRODUCT_KEYS.length),
  cycle: z.enum(['monthly', 'yearly']),
});
export type ChooseProductsRequest = z.infer<typeof chooseProductsRequest>;

const step = z.enum(['security', 'business', 'books', 'products']);

export const onboardingProgress = z.object({
  /** In the order a person is led through them. */
  steps: z.array(
    z.object({
      key: step,
      done: z.boolean(),
      /** What the step is made of, and which of it is there. */
      parts: z.record(z.string(), z.boolean()),
    }),
  ),
  /** The first step not done, or null. */
  next: step.nullable(),
  /** The business is open to its team. */
  complete: z.boolean(),
});
export type OnboardingProgress = z.infer<typeof onboardingProgress>;

/** Registration numbers to check, as a person is about to save them. */
export const registrationCheckRequest = z.strictObject({
  /** ISO 3166-1 alpha-2: the country the numbers are of. */
  country: z.string().length(2),
  registration: z
    .record(text(50), text(200))
    .refine((value) => Object.keys(value).length <= 20, 'too many'),
  /** The business being changed: it does not count against itself. */
  businessId: z.uuid().optional(),
});
export type RegistrationCheckRequest = z.infer<typeof registrationCheckRequest>;

/**
 * The ID numbers given that another of the person's own businesses already
 * has: a warning, never a refusal (ADR 0139). Only businesses the person
 * owns are compared, and no number is sent back.
 */
export const registrationChecked = z.object({
  shared: z.array(
    z.object({
      /** The field's key: "niu". */
      field: z.string(),
      businessId: z.uuid(),
      businessName: z.string(),
    }),
  ),
});
export type RegistrationChecked = z.infer<typeof registrationChecked>;

/** The business made. It is then in /me/businesses, for its owner to enter. */
export const businessStarted = z.object({
  businessId: z.uuid(),
  tenantId: z.uuid(),
  mainBranchId: z.uuid(),
  progress: onboardingProgress,
});
export type BusinessStarted = z.infer<typeof businessStarted>;

export const booksSetUp = z.object({
  /** False when it had a chart already, which it keeps. */
  chartCreated: z.boolean(),
  /** The year this call opened, or null when it had one. */
  fiscalYearOpened: z
    .object({ startDate: z.string(), endDate: z.string() })
    .nullable(),
  progress: onboardingProgress,
});
export type BooksSetUp = z.infer<typeof booksSetUp>;

export const productsChosen = z.object({
  /** False when it had a subscription already, which it keeps. */
  started: z.boolean(),
  /** What the business has now, which may not be what was asked for. */
  products: z.array(z.enum(PRODUCT_KEYS)),
  cycle: z.enum(['monthly', 'yearly']),
  /** ISO 8601, or null when it had no trial. */
  trialEndsAt: z.string().nullable(),
  progress: onboardingProgress,
});
export type ProductsChosen = z.infer<typeof productsChosen>;
