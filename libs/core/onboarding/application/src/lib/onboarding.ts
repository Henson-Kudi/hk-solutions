import type { ProductKey } from '@hk/contracts/product-manifest';
import type { ChartOfAccountsService } from '@hk/core/accounts/application';
import type {
  BillingService,
  StoredSubscription,
} from '@hk/core/billing/application';
import type { BillingCycle } from '@hk/core/billing/domain';
import type { LedgerService } from '@hk/core/ledger/application';
import type { FiscalYear } from '@hk/core/ledger/domain';
import {
  ONBOARDING_ERRORS,
  firstFiscalYearStart,
  hasStrongFactor,
  progressOf,
  type OnboardingProgress,
} from '@hk/core/onboarding/domain';
import type { Actor, BusinessesService } from '@hk/core/tenancy/application';
import {
  TENANCY_ERRORS,
  type Branch,
  type Business,
  type RegisteredBusiness,
  type SharedRegistrationNumber,
  type Tenant,
} from '@hk/core/tenancy/domain';
import {
  DomainError,
  isDomainError,
  toLocalDate,
} from '@hk/platform/universal';

/**
 * Onboarding (ADR 0055, plan section 8.1): the saga that takes a person
 * who has signed up to a business that is open and on trial. It does
 * nothing itself: it asks tenancy, the chart of accounts, the ledger and
 * billing, in order, and each of them keeps its own rules.
 *
 * Each step is made of parts, and each part is done only when it is not
 * there yet. So a step that failed half-way is finished by asking for it
 * again, and a step asked for twice does nothing the second time.
 *
 * None of this runs offline.
 */
export const ONBOARDING_USE_CASES = {
  startBusiness: { name: 'core.onboarding.start_business', offline: false },
  setUpBooks: { name: 'core.onboarding.set_up_books', offline: false },
  chooseProducts: { name: 'core.onboarding.choose_products', offline: false },
  getProgress: { name: 'core.onboarding.get_progress', offline: false },
  listMyBusinesses: {
    name: 'core.onboarding.list_my_businesses',
    offline: false,
  },
  checkRegistration: {
    name: 'core.onboarding.check_registration',
    offline: false,
  },
} as const;

export interface BusinessScope {
  tenantId: string;
  businessId: string;
}

/**
 * What onboarding asks identity, for a person's list of businesses: the
 * shape of identity's AccessService, without depending on it.
 */
export interface MemberAccess {
  /** The businesses the person is an active member of. */
  listBusinesses(input: { userId: string }): Promise<BusinessScope[]>;
  /** What the person is in the business. Refuses one they may not enter. */
  authorize(input: { userId: string; businessId: string }): Promise<{
    tenantId: string;
    businessId: string;
    isOwner: boolean;
    /** The built-in role, or null for one the business made. */
    roleKey: string | null;
    permissions: readonly string[];
    branchIds: readonly string[] | null;
  }>;
}

/** A business in a person's list: what a business switcher shows. */
export interface MyBusiness {
  businessId: string;
  tenantId: string;
  name: string;
  country: string;
  currency: string;
  /** "SETUP" while its owner sets it up, then "ACTIVE". */
  status: Business['status'];
  isOwner: boolean;
  /** The built-in role, or null for one the business made. */
  roleKey: string | null;
}

/** The strong factors a person has: the shape of identity's answer. */
export interface HeldFactors {
  hasPasskey: boolean;
  hasAuthenticator: boolean;
}

export interface OnboardingOptions {
  /** What strong factors a person has (ADR 0094). */
  security: { factsFor(userId: string): Promise<HeldFactors> };
  /** For listMyBusinesses. */
  access: MemberAccess;
  businesses: Pick<
    BusinessesService,
    | 'createBusiness'
    | 'openBusiness'
    | 'completeSetupStep'
    | 'findSharedRegistration'
  >;
  chart: Pick<
    ChartOfAccountsService,
    'listAccounts' | 'createChartFromTemplate' | 'importChart' | 'missingRoles'
  >;
  ledger: Pick<LedgerService, 'listPeriods' | 'openFiscalYear'>;
  billing: Pick<BillingService, 'getSubscription' | 'startSubscription'>;
  /** The instant now, ISO 8601. */
  clock: { now(): string };
}

/** Where a business's chart of accounts comes from. */
export type ChartSource =
  /** The country's template. */
  | { from: 'template' }
  /** A CSV file, as the chart's import reads it. */
  | { from: 'import'; csv: unknown; roleMapping?: unknown };

interface InBusiness {
  scope: BusinessScope;
  /** The signed-in person, as identity vouched for them. */
  actor: Actor;
}

export interface OnboardingService {
  /**
   * Creates the business: tenancy's `createBusiness`, unchanged. It is in
   * SETUP, with its main branch, and the person is its owner.
   *
   * Refused with IDENTITY_STRONG_FACTOR_REQUIRED while the person has
   * neither a passkey nor the authenticator app (ADR 0094).
   *
   * This is the one step that cannot tell it was asked for twice: the
   * route that calls it must be idempotent, as every route that writes is.
   */
  startBusiness(
    input: Parameters<BusinessesService['createBusiness']>[0],
  ): Promise<{
    tenant: Tenant;
    business: Business;
    mainBranch: Branch;
    progress: OnboardingProgress;
  }>;

  /**
   * Gives the business its books. The owner's to do.
   *
   * - Its chart of accounts, from `chart`, when it has none. A business
   *   that has a chart keeps it, whatever is asked.
   * - Its first fiscal year, when it has none: the fiscal year that holds
   *   today, in the business's own time zone (`firstFiscalYearStart`).
   * - Tenancy's `chart` step, when it is not marked.
   *
   * `chartCreated` and `fiscalYearOpened` say what this call did.
   */
  setUpBooks(input: InBusiness & { chart: ChartSource }): Promise<{
    business: Business;
    progress: OnboardingProgress;
    chartCreated: boolean;
    fiscalYearOpened: FiscalYear | null;
  }>;

  /**
   * The business chooses what it uses. The owner's to do.
   *
   * - Its subscription, with its trials, when it has none
   *   (`startSubscription`). A business that has one keeps it, whatever is
   *   asked: changing products is billing's.
   * - Tenancy's `products` step, when it is not marked. With the books
   *   done, that opens the business to its team.
   *
   * `started` says whether this call started the subscription.
   */
  chooseProducts(
    input: InBusiness & {
      products: readonly ProductKey[];
      cycle: BillingCycle;
    },
  ): Promise<{
    business: Business;
    progress: OnboardingProgress;
    subscription: StoredSubscription;
    started: boolean;
  }>;

  /** Where the business is in its set-up. The owner's to ask. */
  getProgress(input: InBusiness): Promise<OnboardingProgress>;
  /**
   * The businesses the person can enter now, by name. A business still
   * being set up is listed for its owner only (Henson, 2026-12-11): no one
   * else can enter it yet. A membership that ends while the list is made
   * is left out.
   */
  listMyBusinesses(input: { userId: string }): Promise<MyBusiness[]>;
  /**
   * Which of the registration numbers given another business the person
   * owns, in the same country, already has (ADR 0139): to warn before they
   * are saved, as a second shop is most often a branch. Never a refusal,
   * and businesses of others are never compared. `businessId` is the one
   * being changed, left out of the comparison. A number the country
   * refuses is refused, as it would be when saved.
   */
  checkRegistration(input: {
    userId: string;
    country: string;
    registration: unknown;
    businessId?: string;
  }): Promise<SharedRegistrationNumber[]>;
}

const securityFirst = (): DomainError =>
  new DomainError(
    ONBOARDING_ERRORS.STRONG_FACTOR_REQUIRED,
    'Set up a passkey or the authenticator app first.',
    { kind: 'forbidden' },
  );

const denied = (): DomainError =>
  new DomainError(
    ONBOARDING_ERRORS.ACCESS_DENIED,
    'Only the owner sets a business up.',
    { kind: 'forbidden' },
  );

export const createOnboarding = (
  options: OnboardingOptions,
): OnboardingService => {
  const { security, access, businesses, chart, ledger, billing, clock } =
    options;

  /** The business, for its owner. */
  const enter = async (input: InBusiness): Promise<Business> => {
    if (!input.actor.isOwner) throw denied();
    return businesses.openBusiness(input);
  };

  /** Marks one of tenancy's steps, when it is not marked already. */
  const mark = async (
    input: InBusiness,
    business: Business,
    step: 'chart' | 'products',
  ): Promise<Business> =>
    business.setupStepsDone.includes(step)
      ? business
      : businesses.completeSetupStep({ ...input, step });

  const progressFor = (
    business: Business,
    held: HeldFactors,
    has: { chart: boolean; fiscalYear: boolean; subscription: boolean },
  ): OnboardingProgress =>
    progressOf({
      hasPasskey: held.hasPasskey,
      hasAuthenticator: held.hasAuthenticator,
      status: business.status,
      setupStepsDone: business.setupStepsDone,
      hasChart: has.chart,
      hasFiscalYear: has.fiscalYear,
      hasSubscription: has.subscription,
    });

  /** The owner's: every step but the first is the owner's to do. */
  const heldBy = ({ actor }: InBusiness): Promise<HeldFactors> =>
    security.factsFor(actor.userId);

  const within = (input: InBusiness): InBusiness => ({
    scope: input.scope,
    actor: input.actor,
  });

  return {
    startBusiness: async (input) => {
      const held = await security.factsFor(input.userId);
      if (!hasStrongFactor(held)) throw securityFirst();
      const created = await businesses.createBusiness(input);
      return {
        ...created,
        progress: progressFor(created.business, held, {
          chart: false,
          fiscalYear: false,
          subscription: false,
        }),
      };
    },

    setUpBooks: async (input) => {
      const business = await enter(input);
      const who = within(input);

      const chartCreated = (await chart.listAccounts(who)).length === 0;
      if (chartCreated) {
        if (input.chart.from === 'import') {
          await chart.importChart({
            ...who,
            csv: input.chart.csv,
            roleMapping: input.chart.roleMapping,
          });
        } else {
          await chart.createChartFromTemplate(who);
        }
      }

      let fiscalYearOpened: FiscalYear | null = null;
      if ((await ledger.listPeriods(who)).length === 0) {
        const start = firstFiscalYearStart({
          today: toLocalDate(new Date(clock.now()), business.timeZone),
          startMonth: business.fiscalYearStartMonth,
        });
        if (!start.ok) throw start.error;
        fiscalYearOpened = (
          await ledger.openFiscalYear({ ...who, startDate: start.value })
        ).fiscalYear;
      }

      const after = await mark(who, business, 'chart');
      return {
        business: after,
        progress: progressFor(after, await heldBy(input), {
          chart: true,
          fiscalYear: true,
          subscription: (await billing.getSubscription(who)) !== null,
        }),
        chartCreated,
        fiscalYearOpened,
      };
    },

    chooseProducts: async (input) => {
      const business = await enter(input);
      const who = within(input);

      const existing = await billing.getSubscription(who);
      // The chart must hold what the products will post to (ADR 0145): an
      // imported one may not. Refused before anything is started. With no
      // chart yet, the books come after and check these products' roles
      // themselves (ADR 0146), so either order still works.
      if (existing === null && (await chart.listAccounts(who)).length > 0) {
        const missing = await chart.missingRoles({
          ...who,
          products: input.products,
        });
        if (missing.length > 0)
          throw new DomainError(
            ONBOARDING_ERRORS.CHART_ROLES_MISSING,
            'The chart has no account for a role these products post to.',
            {
              kind: 'validation',
              details: {
                count: missing.length,
                first: missing[0]?.role ?? null,
              },
            },
          );
      }
      const subscription =
        existing ??
        (
          await billing.startSubscription({
            ...who,
            products: input.products,
            cycle: input.cycle,
          })
        ).stored;

      const after = await mark(who, business, 'products');
      return {
        business: after,
        progress: progressFor(after, await heldBy(input), {
          chart: (await chart.listAccounts(who)).length > 0,
          fiscalYear: (await ledger.listPeriods(who)).length > 0,
          subscription: true,
        }),
        subscription,
        started: existing === null,
      };
    },

    getProgress: async (input) => {
      const business = await enter(input);
      const who = within(input);
      return progressFor(business, await heldBy(input), {
        chart: (await chart.listAccounts(who)).length > 0,
        fiscalYear: (await ledger.listPeriods(who)).length > 0,
        subscription: (await billing.getSubscription(who)) !== null,
      });
    },

    listMyBusinesses: async ({ userId }) => {
      const listed: MyBusiness[] = [];
      for (const { businessId } of await access.listBusinesses({ userId })) {
        try {
          const allowed = await access.authorize({ userId, businessId });
          const business = await businesses.openBusiness({
            scope: { tenantId: allowed.tenantId, businessId },
            actor: {
              userId,
              isOwner: allowed.isOwner,
              permissions: allowed.permissions,
              branchIds: allowed.branchIds,
            },
          });
          listed.push({
            businessId,
            tenantId: allowed.tenantId,
            name: business.name,
            country: business.country,
            currency: business.currency,
            status: business.status,
            isOwner: allowed.isOwner,
            roleKey: allowed.roleKey,
          });
        } catch (error) {
          // Not enterable now: in set-up and not theirs, or the membership
          // ended a moment ago. Anything else is a failure.
          if (isDomainError(error) && NOT_LISTED.has(error.code)) continue;
          throw error;
        }
      }
      return listed.sort(
        (a, b) =>
          a.name.localeCompare(b.name) ||
          a.businessId.localeCompare(b.businessId),
      );
    },

    checkRegistration: async ({
      userId,
      country,
      registration,
      businessId,
    }) => {
      const others: RegisteredBusiness[] = [];
      for (const listed of await access.listBusinesses({ userId })) {
        if (listed.businessId === businessId) continue;
        try {
          const allowed = await access.authorize({
            userId,
            businessId: listed.businessId,
          });
          // Only the person's own: a business they work in is someone else's.
          if (!allowed.isOwner) continue;
          const business = await businesses.openBusiness({
            scope: {
              tenantId: allowed.tenantId,
              businessId: listed.businessId,
            },
            actor: {
              userId,
              isOwner: true,
              permissions: allowed.permissions,
              branchIds: allowed.branchIds,
            },
          });
          if (business.country !== country) continue;
          others.push({
            businessId: business.id,
            name: business.name,
            registration: business.registration,
          });
        } catch (error) {
          if (isDomainError(error) && NOT_LISTED.has(error.code)) continue;
          throw error;
        }
      }
      return businesses.findSharedRegistration({
        country,
        registration,
        others,
      });
    },
  };
};

/** Refusals that mean "not for this person now", not that something failed. */
const NOT_LISTED = new Set([
  TENANCY_ERRORS.BUSINESS_IN_SETUP,
  // Identity's code, written out: onboarding does not depend on identity.
  'IDENTITY_ACCESS_DENIED',
]);
