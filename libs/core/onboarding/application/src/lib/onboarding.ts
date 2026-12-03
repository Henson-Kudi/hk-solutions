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
  progressOf,
  type OnboardingProgress,
} from '@hk/core/onboarding/domain';
import type { Actor, BusinessesService } from '@hk/core/tenancy/application';
import type { Branch, Business, Tenant } from '@hk/core/tenancy/domain';
import { DomainError, toLocalDate } from '@hk/platform/universal';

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
} as const;

export interface BusinessScope {
  tenantId: string;
  businessId: string;
}

export interface OnboardingOptions {
  businesses: Pick<
    BusinessesService,
    'createBusiness' | 'openBusiness' | 'completeSetupStep'
  >;
  chart: Pick<
    ChartOfAccountsService,
    'listAccounts' | 'createChartFromTemplate' | 'importChart'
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
}

const denied = (): DomainError =>
  new DomainError(
    ONBOARDING_ERRORS.ACCESS_DENIED,
    'Only the owner sets a business up.',
    { kind: 'forbidden' },
  );

export const createOnboarding = (
  options: OnboardingOptions,
): OnboardingService => {
  const { businesses, chart, ledger, billing, clock } = options;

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
    has: { chart: boolean; fiscalYear: boolean; subscription: boolean },
  ): OnboardingProgress =>
    progressOf({
      status: business.status,
      setupStepsDone: business.setupStepsDone,
      hasChart: has.chart,
      hasFiscalYear: has.fiscalYear,
      hasSubscription: has.subscription,
    });

  const within = (input: InBusiness): InBusiness => ({
    scope: input.scope,
    actor: input.actor,
  });

  return {
    startBusiness: async (input) => {
      const created = await businesses.createBusiness(input);
      return {
        ...created,
        progress: progressFor(created.business, {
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
        progress: progressFor(after, {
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
        progress: progressFor(after, {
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
      return progressFor(business, {
        chart: (await chart.listAccounts(who)).length > 0,
        fiscalYear: (await ledger.listPeriods(who)).length > 0,
        subscription: (await billing.getSubscription(who)) !== null,
      });
    },
  };
};
