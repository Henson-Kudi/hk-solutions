import type { ProductKey, ProductOrCore } from '@hk/contracts/product-manifest';
import {
  DEFAULT_POLICY,
  ENTITLEMENT_ERRORS,
  addDays,
  enabledProductsOf,
  entitlementsOf,
  judgeAccess,
  judgeRequirements,
  parseGrant,
  parseIncluded,
  parsePolicy,
  parseProduct,
  parseTrialDays,
  usageOf,
  type AccessMode,
  type AccessPolicy,
  type Claim,
  type Entitlement,
  type Usage,
} from '@hk/core/entitlements/domain';
import { DomainError, type Result } from '@hk/platform/universal';
import type {
  BusinessScope,
  ClaimRepository,
  EntitlementsAudit,
  EntitlementsClock,
  EntitlementsUnitOfWork,
  PolicyStore,
  StaffActor,
  StoredPolicy,
} from './ports';

/**
 * What a business may use (ADR 0045).
 *
 * Reading is for everything that checks access: the gateway, each
 * service, permissions, features, the apps. Writing is for three callers
 * only: billing (subscriptions), onboarding and billing (trials), and
 * HK's staff (grants, and the grace policy).
 */
export const ENTITLEMENT_USE_CASES = {
  // A device keeps the last answer; how long it may rely on it is sync's rule.
  entitlements: { name: 'core.entitlements.read', offline: true },
  assertAccess: { name: 'core.entitlements.assert_access', offline: true },
  usage: { name: 'core.entitlements.usage', offline: true },
  startTrial: { name: 'core.entitlements.start_trial', offline: false },
  setSubscription: {
    name: 'core.entitlements.set_subscription',
    offline: false,
  },
  grant: { name: 'core.entitlements.grant', offline: false },
  revokeGrant: { name: 'core.entitlements.revoke_grant', offline: false },
  listClaims: { name: 'core.entitlements.list_claims', offline: false },
  getPolicy: { name: 'core.entitlements.get_policy', offline: false },
  setPolicy: { name: 'core.entitlements.set_policy', offline: false },
} as const;

/** What HK's staff need, in HK's own admin: not a business's permissions. */
export const STAFF_PERMISSIONS = {
  viewClaims: 'platform:entitlements.view',
  grant: 'platform:entitlements.grant',
  setPolicy: 'platform:entitlements.policy',
} as const;

export interface EntitlementsOptions {
  claims: ClaimRepository;
  policies: PolicyStore;
  unitOfWork: EntitlementsUnitOfWork;
  clock: EntitlementsClock;
  /** Makes claim ids: a UUID v7 generator in production. */
  newId: () => string;
  audit?: EntitlementsAudit;
}

/** One product of a subscription, as billing sets it. */
export interface SubscriptionItem {
  product: unknown;
  included: unknown;
  /** The paid period: ISO instants. */
  startsAt: string;
  endsAt: string;
}

export interface EntitlementsService {
  /** Every product the business has a claim on, and where it stands now. */
  entitlements(input: { scope: BusinessScope }): Promise<Entitlement[]>;
  /** The products fully usable now: what permissions and features ask. */
  enabledProducts(scope: BusinessScope): Promise<ProductKey[]>;
  /** Rejects with PRODUCT_NOT_ENABLED or PRODUCT_READ_ONLY. */
  assertAccess(input: {
    scope: BusinessScope;
    product: ProductOrCore;
    mode: AccessMode;
  }): Promise<void>;
  /** A meter's use against what is included. It never refuses. */
  usage(input: {
    scope: BusinessScope;
    meter: string;
    used: number;
  }): Promise<Usage>;

  /** A product's one trial, from now for `days`. */
  startTrial(input: {
    scope: BusinessScope;
    product: unknown;
    days: unknown;
    included: unknown;
  }): Promise<Claim>;
  /**
   * What the business's subscription gives, product by product: a claim
   * is made the first time and its terms changed after. A product left
   * out keeps its claim, which runs to its own end. A claim still running
   * when its next period is written, with no gap between them, keeps its
   * start and takes the new end: paying early takes nothing away (ADR 0102).
   */
  setSubscription(input: {
    scope: BusinessScope;
    items: readonly SubscriptionItem[];
  }): Promise<Claim[]>;

  grant(input: {
    staff: StaffActor;
    scope: BusinessScope;
    product: unknown;
    included: unknown;
    reason: unknown;
    endsAt: unknown;
  }): Promise<Claim>;
  /** Takes a grant back now. It stays in the history. */
  revokeGrant(input: {
    staff: StaffActor;
    scope: BusinessScope;
    claimId: string;
  }): Promise<Claim>;
  listClaims(input: {
    staff: StaffActor;
    scope: BusinessScope;
  }): Promise<Claim[]>;

  /** HK's policy: the default until staff set one (version 0). */
  getPolicy(): Promise<StoredPolicy>;
  setPolicy(input: {
    staff: StaffActor;
    graceDays: unknown;
    readOnlyDays: unknown;
    version: number;
  }): Promise<StoredPolicy>;
}

const valueOf = <T>(result: Result<T>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

const invalid = (field: string, reason: string): DomainError =>
  new DomainError(ENTITLEMENT_ERRORS.FIELD_INVALID, 'A field is not valid.', {
    kind: 'validation',
    details: { field, reason },
  });

/** An ISO instant, or a refusal. */
const instantOf = (field: string, value: unknown): string => {
  const time =
    typeof value === 'string' ? new Date(value).getTime() : Number.NaN;
  if (Number.isNaN(time)) throw invalid(field, 'invalid');
  return new Date(time).toISOString();
};

/**
 * Every use case for a business may be called from inside a unit of work
 * that another service of core has open for that business (ADR 0056):
 * billing starts trials and writes claims in the unit of work that saves
 * the subscription or marks the charge paid; identity asks which products
 * are enabled while it authorises. What is written then commits, or is
 * rolled back, with the caller's work. The policy is read in that unit of
 * work.
 */
export const createEntitlements = (
  options: EntitlementsOptions,
): EntitlementsService => {
  const { claims, policies, unitOfWork, clock, newId, audit } = options;

  /**
   * HK's policy, read in the unit of work that is open: the business's
   * own, which may be one another service opened (ADR 0056).
   */
  const policyHere = async (): Promise<AccessPolicy> =>
    (await policies.getPolicy())?.policy ?? DEFAULT_POLICY;

  const need = (staff: StaffActor, permission: string): void => {
    if (!staff.permissions.includes(permission)) {
      throw new DomainError(
        ENTITLEMENT_ERRORS.ACCESS_DENIED,
        'You do not have access to do this.',
        { kind: 'forbidden' },
      );
    }
  };

  const read = (scope: BusinessScope): Promise<Entitlement[]> =>
    unitOfWork.tenant(scope, async () =>
      entitlementsOf(
        await claims.listClaims(),
        clock.now(),
        await policyHere(),
      ),
    );

  const service: EntitlementsService = {
    entitlements: ({ scope }) => read(scope),

    enabledProducts: async (scope) => enabledProductsOf(await read(scope)),

    assertAccess: async ({ scope, product, mode }) => {
      valueOf(judgeAccess(await read(scope), product, mode));
    },

    usage: async ({ scope, meter, used }) => {
      if (!Number.isInteger(used) || used < 0) throw invalid('used', 'invalid');
      return usageOf(await read(scope), meter, used);
    },

    startTrial: async (input) => {
      const product = valueOf(parseProduct(input.product));
      const days = valueOf(parseTrialDays(input.days));
      const included = valueOf(parseIncluded(input.included));
      return unitOfWork.tenant(input.scope, async () => {
        const policy = await policyHere();
        const now = clock.now();
        const held = await claims.listClaims();
        if (
          held.some(
            (claim) => claim.source === 'TRIAL' && claim.product === product,
          )
        ) {
          throw new DomainError(
            ENTITLEMENT_ERRORS.TRIAL_ALREADY_USED,
            'The business has tried this product before.',
            { kind: 'conflict', details: { product } },
          );
        }
        const enabled = enabledProductsOf(entitlementsOf(held, now, policy));
        if (product !== 'core' && enabled.includes(product)) {
          throw new DomainError(
            ENTITLEMENT_ERRORS.ALREADY_ENABLED,
            'The business already has this product.',
            { kind: 'conflict', details: { product } },
          );
        }
        valueOf(judgeRequirements(enabled, product));
        const claim: Claim = {
          id: newId(),
          product,
          source: 'TRIAL',
          included,
          startsAt: now,
          endsAt: addDays(now, days),
          reason: null,
          grantedBy: null,
          revokedAt: null,
          revokedBy: null,
        };
        await claims.insertClaim(claim);
        await audit?.record({
          scope: input.scope,
          staffId: null,
          action: 'create',
          entityType: 'core.entitlement_claim',
          entityId: claim.id,
          details: { product, source: 'TRIAL', days },
        });
        return claim;
      });
    },

    setSubscription: async (input) => {
      const items = input.items.map((item) => {
        const startsAt = instantOf('startsAt', item.startsAt);
        const endsAt = instantOf('endsAt', item.endsAt);
        if (endsAt <= startsAt) throw invalid('endsAt', 'before_start');
        return {
          product: valueOf(parseProduct(item.product)),
          included: valueOf(parseIncluded(item.included)),
          startsAt,
          endsAt,
        };
      });
      const products = items.map((item) => item.product);
      if (new Set(products).size !== products.length) {
        throw invalid('items', 'repeated');
      }
      return unitOfWork.tenant(input.scope, async () => {
        const policy = await policyHere();
        const enabled = enabledProductsOf(
          entitlementsOf(await claims.listClaims(), clock.now(), policy),
        );
        const together = [
          ...enabled,
          ...products.filter(
            (product): product is ProductKey => product !== 'core',
          ),
        ];
        for (const product of products) {
          valueOf(judgeRequirements(together, product));
        }
        const saved: Claim[] = [];
        for (const item of items) {
          const existing = await claims.findSubscriptionClaim(item.product);
          if (existing) {
            // Paid before it starts, with no gap: what it has runs on (ADR 0102).
            const runsOn =
              clock.now() < existing.endsAt &&
              existing.startsAt < item.startsAt &&
              item.startsAt <= existing.endsAt;
            const terms = runsOn
              ? { ...item, startsAt: existing.startsAt }
              : item;
            await claims.updateClaimTerms(existing.id, terms);
            saved.push({ ...existing, ...terms });
          } else {
            const claim: Claim = {
              id: newId(),
              source: 'SUBSCRIPTION',
              reason: null,
              grantedBy: null,
              revokedAt: null,
              revokedBy: null,
              ...item,
            };
            await claims.insertClaim(claim);
            saved.push(claim);
          }
          await audit?.record({
            scope: input.scope,
            staffId: null,
            action: existing ? 'update' : 'create',
            entityType: 'core.entitlement_claim',
            entityId: saved[saved.length - 1]?.id ?? '',
            details: {
              product: item.product,
              source: 'SUBSCRIPTION',
              endsAt: item.endsAt,
            },
          });
        }
        return saved;
      });
    },

    grant: async (input) => {
      need(input.staff, STAFF_PERMISSIONS.grant);
      const product = valueOf(parseProduct(input.product));
      const included = valueOf(parseIncluded(input.included));
      return unitOfWork.tenant(input.scope, async () => {
        const policy = await policyHere();
        const now = clock.now();
        const { reason, endsAt } = valueOf(
          parseGrant({ reason: input.reason, endsAt: input.endsAt }, now),
        );
        valueOf(
          judgeRequirements(
            enabledProductsOf(
              entitlementsOf(await claims.listClaims(), now, policy),
            ),
            product,
          ),
        );
        const claim: Claim = {
          id: newId(),
          product,
          source: 'GRANT',
          included,
          startsAt: now,
          endsAt,
          reason,
          grantedBy: input.staff.staffId,
          revokedAt: null,
          revokedBy: null,
        };
        await claims.insertClaim(claim);
        await audit?.record({
          scope: input.scope,
          staffId: input.staff.staffId,
          action: 'create',
          entityType: 'core.entitlement_claim',
          entityId: claim.id,
          details: { product, source: 'GRANT', endsAt, reason },
        });
        return claim;
      });
    },

    revokeGrant: async (input) => {
      need(input.staff, STAFF_PERMISSIONS.grant);
      return unitOfWork.tenant(input.scope, async () => {
        const claim = await claims.findClaim(input.claimId);
        // Only a grant is staff's to take back: billing ends a subscription.
        if (!claim || claim.source !== 'GRANT') {
          throw new DomainError(
            ENTITLEMENT_ERRORS.CLAIM_NOT_FOUND,
            'The grant was not found.',
            { kind: 'not-found' },
          );
        }
        if (claim.revokedAt !== null) return claim;
        const at = clock.now();
        await claims.revokeClaim(claim.id, at, input.staff.staffId);
        await audit?.record({
          scope: input.scope,
          staffId: input.staff.staffId,
          action: 'update',
          entityType: 'core.entitlement_claim',
          entityId: claim.id,
          details: { product: claim.product, source: 'GRANT', revoked: true },
        });
        return { ...claim, revokedAt: at, revokedBy: input.staff.staffId };
      });
    },

    listClaims: async (input) => {
      need(input.staff, STAFF_PERMISSIONS.viewClaims);
      return unitOfWork.tenant(input.scope, () => claims.listClaims());
    },

    getPolicy: async () =>
      (await unitOfWork.system(() => policies.getPolicy())) ?? {
        policy: DEFAULT_POLICY,
        version: 0,
      },

    setPolicy: async (input) => {
      need(input.staff, STAFF_PERMISSIONS.setPolicy);
      const policy = valueOf(
        parsePolicy({
          graceDays: input.graceDays,
          readOnlyDays: input.readOnlyDays,
        }),
      );
      return unitOfWork.system(async () => {
        const before = (await policies.getPolicy()) ?? {
          policy: DEFAULT_POLICY,
          version: 0,
        };
        const saved = await policies.savePolicy(policy, input.version);
        await audit?.record({
          scope: null,
          staffId: input.staff.staffId,
          action: before.version === 0 ? 'create' : 'update',
          entityType: 'core.entitlement_policy',
          entityId: 'platform',
          details: {
            graceDays: policy.graceDays,
            readOnlyDays: policy.readOnlyDays,
            graceDaysBefore: before.policy.graceDays,
          },
        });
        return saved;
      });
    },
  };
  return service;
};
