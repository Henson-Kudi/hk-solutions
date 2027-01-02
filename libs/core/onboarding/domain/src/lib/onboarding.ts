import {
  DomainError,
  err,
  localDateOf,
  localDateParts,
  ok,
  parseLocalDate,
  type LocalDate,
  type Result,
} from '@hk/platform/universal';

/**
 * Onboarding (ADR 0055): what a new business has done, what is next, and
 * which fiscal year is its first.
 *
 * Pure, so the checklist a person sees is worked out the same way on the
 * server and on a device. Doing the steps is the server's
 * (core/onboarding/application).
 */

export const ONBOARDING_ERRORS = {
  FIELD_INVALID: 'ONBOARDING_FIELD_INVALID',
  /** Only the owner sets a business up. */
  ACCESS_DENIED: 'ONBOARDING_ACCESS_DENIED',
  /**
   * The person has neither a passkey nor the authenticator. Identity's
   * code, written out: a client shows the same screen as for a setup-only
   * session, and onboarding does not depend on identity.
   */
  STRONG_FACTOR_REQUIRED: 'IDENTITY_STRONG_FACTOR_REQUIRED',
  /**
   * The chart lacks an account for a role the products chosen post to
   * (ADR 0145). Details: how many, and the first.
   */
  CHART_ROLES_MISSING: 'ONBOARDING_CHART_ROLES_MISSING',
} as const;

/**
 * The steps a business must finish before it opens to its team, in the
 * order a person is led through them. Either of the last two may be done
 * first.
 *
 *   security   its owner has a passkey or the authenticator app (ADR 0094):
 *              a business cannot be created before
 *   business   it exists: its identity, its account, its main branch
 *   books      its chart of accounts, and its first fiscal year
 *   products   what it uses: its subscription, and with it its trials
 */
export const ONBOARDING_STEPS = [
  'security',
  'business',
  'books',
  'products',
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/** What is known about a business that exists. */
export interface OnboardingFacts {
  /** The owner has a passkey. */
  hasPasskey: boolean;
  /** The owner has the authenticator app on. */
  hasAuthenticator: boolean;
  /** "SETUP" while it is being set up; "ACTIVE" once it is open. */
  status: 'SETUP' | 'ACTIVE';
  /** Tenancy's set-up steps finished so far: "chart", "products". */
  setupStepsDone: readonly string[];
  /** It has a chart of accounts. */
  hasChart: boolean;
  /** It has a fiscal year to post into. */
  hasFiscalYear: boolean;
  /** It has chosen its products: it has a subscription. */
  hasSubscription: boolean;
}

export interface OnboardingProgress {
  steps: {
    key: OnboardingStep;
    done: boolean;
    /**
     * What the step is made of, and which parts are there. A step that
     * was interrupted has some and not others; doing it again does the
     * rest. `security` alone is done with either of its parts.
     */
    parts: Readonly<Record<string, boolean>>;
  }[];
  /** The first step not done, or null. */
  next: OnboardingStep | null;
  /** The business is open to its team. */
  complete: boolean;
}

/** One of the two is enough (ADR 0094). */
export const hasStrongFactor = (
  facts: Pick<OnboardingFacts, 'hasPasskey' | 'hasAuthenticator'>,
): boolean => facts.hasPasskey || facts.hasAuthenticator;

/**
 * Where a business is in its set-up.
 *
 * - `security` is done when the owner has a passkey or the authenticator.
 * - `business` is done: the facts are those of a business that exists.
 * - `books` is done when the business has a chart and a fiscal year and
 *   tenancy's `chart` step is marked.
 * - `products` is done when it has a subscription and tenancy's
 *   `products` step is marked.
 * - It is complete when the business is ACTIVE, which tenancy decides
 *   (ADR 0024): both of its steps marked.
 */
export const progressOf = (facts: OnboardingFacts): OnboardingProgress => {
  const marked = (step: string): boolean => facts.setupStepsDone.includes(step);
  const security = {
    passkey: facts.hasPasskey,
    authenticator: facts.hasAuthenticator,
  };
  const books = {
    chart: facts.hasChart,
    fiscalYear: facts.hasFiscalYear,
    marked: marked('chart'),
  };
  const products = {
    subscription: facts.hasSubscription,
    marked: marked('products'),
  };
  const all = (parts: Readonly<Record<string, boolean>>): boolean =>
    Object.values(parts).every(Boolean);
  const steps: OnboardingProgress['steps'] = [
    { key: 'security', done: hasStrongFactor(facts), parts: security },
    { key: 'business', done: true, parts: { created: true } },
    { key: 'books', done: all(books), parts: books },
    { key: 'products', done: all(products), parts: products },
  ];
  return {
    steps,
    next: steps.find((step) => !step.done)?.key ?? null,
    complete: facts.status === 'ACTIVE',
  };
};

const invalid = (field: string): Result<never> =>
  err(
    new DomainError(
      ONBOARDING_ERRORS.FIELD_INVALID,
      'The value is not valid.',
      { details: { field } },
    ),
  );

/**
 * The first day of a business's first fiscal year: the fiscal year that
 * holds `today` (decided by Henson), for a year that starts in
 * `startMonth`. With a January start and today in March 2027, it is
 * 1 January 2027; with a July start, 1 July 2026.
 *
 * `today` is the business's own date, in its time zone (ADR 0054).
 * Refused when it is not a date, or the month is not 1 to 12.
 */
export const firstFiscalYearStart = (input: {
  today: unknown;
  startMonth: unknown;
}): Result<LocalDate> => {
  const today =
    typeof input.today === 'string' ? parseLocalDate(input.today) : null;
  if (!today || !today.ok) return invalid('today');
  const month = input.startMonth;
  if (
    typeof month !== 'number' ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  ) {
    return invalid('startMonth');
  }
  const { year, month: thisMonth } = localDateParts(today.value);
  return ok(localDateOf(thisMonth >= month ? year : year - 1, month, 1));
};
