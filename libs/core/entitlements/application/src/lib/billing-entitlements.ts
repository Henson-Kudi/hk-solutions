import { ENTITLEMENT_ERRORS } from '@hk/core/entitlements/domain';
import { DomainError, isDomainError } from '@hk/platform/universal';
import type { EntitlementsService } from './entitlements';
import type {
  BusinessScope,
  ClaimRepository,
  EntitlementsUnitOfWork,
} from './ports';

/**
 * Entitlements, as billing needs it.
 *
 * core/billing asks two things of entitlements through its `TrialStarter`
 * and `SubscriptionClaims` ports: to start a product's trial, and to write
 * what a paid period gives. This is entitlements' answer. It has the
 * ports' shape, and is given to billing where the server is put together.
 *
 * Billing calls both inside the unit of work it has open for the business
 * (ADR 0049, ADR 0050), and entitlements joins it (ADR 0056): the trial or
 * the claims are saved with billing's own rows, or not at all.
 */
export interface BillingEntitlementsOptions {
  entitlements: Pick<EntitlementsService, 'startTrial' | 'setSubscription'>;
  /** The same storage the service was made with. */
  claims: Pick<ClaimRepository, 'listClaims'>;
  unitOfWork: Pick<EntitlementsUnitOfWork, 'tenant'>;
}

export interface BillingEntitlementsAdapter {
  /**
   * Starts a product's trial. `started` is false, and nothing is written,
   * when the business has nothing to try: it tried the product before, or
   * it already has it (a grant, say). Any other refusal is thrown, and
   * undoes billing's unit of work.
   *
   * Whether the product was tried before is looked up first, not learnt
   * from a refusal. When two requests start the same trial at once, the
   * second one's row is refused by the database, and that ends its
   * transaction: it must fail as a whole (ENTITLEMENTS_TRIAL_ALREADY_USED),
   * not go on as if nothing had happened.
   */
  startTrial(input: {
    scope: BusinessScope;
    /** A product key, or "core". */
    product: string;
    days: number;
    included: Readonly<Record<string, number>>;
  }): Promise<{ started: boolean; endsAt: string | null }>;
  /** Writes what a paid subscription gives, product by product. */
  setSubscription(input: {
    scope: BusinessScope;
    items: readonly {
      product: string;
      included: Readonly<Record<string, number>>;
      startsAt: string;
      endsAt: string;
    }[];
  }): Promise<void>;
}

const NOTHING_TO_TRY = { started: false, endsAt: null } as const;

export const createBillingEntitlements = (
  options: BillingEntitlementsOptions,
): BillingEntitlementsAdapter => {
  const { entitlements, claims, unitOfWork } = options;
  return {
    startTrial: (input) =>
      unitOfWork.tenant(input.scope, async () => {
        const tried = (await claims.listClaims()).some(
          (claim) =>
            claim.source === 'TRIAL' && claim.product === input.product,
        );
        if (tried) return NOTHING_TO_TRY;
        try {
          const claim = await entitlements.startTrial(input);
          return { started: true, endsAt: claim.endsAt };
        } catch (error) {
          // Refused before anything was written: the business has the product.
          if (
            isDomainError(error) &&
            error.code === ENTITLEMENT_ERRORS.ALREADY_ENABLED
          ) {
            return NOTHING_TO_TRY;
          }
          throw error;
        }
      }),
    setSubscription: async (input) => {
      await entitlements.setSubscription(input);
    },
  };
};

/** HK's own billing settings, in whole days or hours: set where the server is put together. */
export interface BillingSettings {
  /** How long before a new price applies a business is told. */
  priceMoveNoticeDays: number;
  /** How long before a period ends its renewal charge is issued. */
  renewalLeadDays: number;
  /** How long an issued charge can be paid. */
  chargeValidDays: number;
  /**
   * Hours after a charge's expiry that the renewals scheduler waits before
   * it expires it, so a payment received in time and confirmed late still
   * pays it (ADR 0077).
   */
  expiryMarginHours: number;
}

/**
 * HK's settings that billing reads (its `BillingPolicyReader` port): the
 * grace is entitlements' own policy, as HK's staff set it (ADR 0045); the
 * rest are billing's, given here.
 *
 * Billing asks outside any unit of work, and entitlements opens its own
 * to read the policy. The settings are checked once, when this is made: a
 * setting that is not a whole number, zero or more, is a mistake in the
 * server's configuration and stops it starting.
 */
export const createBillingPolicy = (options: {
  entitlements: Pick<EntitlementsService, 'getPolicy'>;
  settings: BillingSettings;
}): {
  policy(): Promise<BillingSettings & { graceDays: number }>;
} => {
  const { entitlements } = options;
  const settings: BillingSettings = {
    priceMoveNoticeDays: options.settings.priceMoveNoticeDays,
    renewalLeadDays: options.settings.renewalLeadDays,
    chargeValidDays: options.settings.chargeValidDays,
    expiryMarginHours: options.settings.expiryMarginHours,
  };
  for (const [name, value] of Object.entries(settings)) {
    if (!Number.isInteger(value) || value < 0) {
      throw new DomainError(
        ENTITLEMENT_ERRORS.FIELD_INVALID,
        'A billing setting is not a whole number.',
        { kind: 'invariant', details: { field: name } },
      );
    }
  }
  return {
    policy: async () => ({
      graceDays: (await entitlements.getPolicy()).policy.graceDays,
      ...settings,
    }),
  };
};
