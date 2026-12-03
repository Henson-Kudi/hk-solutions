import type { AccessPolicy, Claim } from '@hk/core/entitlements/domain';

/** One business of one account. */
export interface BusinessScope {
  tenantId: string;
  businessId: string;
}

/** A member of HK's own staff, as the admin gateway established them. */
export interface StaffActor {
  staffId: string;
  permissions: readonly string[];
}

/**
 * Runs work as one unit: `tenant` inside one business, `system` for what
 * belongs to no business (HK's own policy).
 */
export interface EntitlementsUnitOfWork {
  tenant<T>(scope: BusinessScope, action: () => Promise<T>): Promise<T>;
  system<T>(action: () => Promise<T>): Promise<T>;
}

/**
 * The claims of the current business. Every implementation passes
 * claimRepositoryConformance. Calls run inside EntitlementsUnitOfWork.tenant.
 */
export interface ClaimRepository {
  /** Every claim of the business, taken back or not, oldest first. */
  listClaims(): Promise<Claim[]>;
  findClaim(claimId: string): Promise<Claim | null>;
  /**
   * Rejects with ENTITLEMENTS_TRIAL_ALREADY_USED for a second trial of a
   * product, ever, and ENTITLEMENTS_FIELD_INVALID for a second
   * subscription claim of a product.
   */
  insertClaim(claim: Claim): Promise<void>;
  /** The subscription claim of a product, if the business has one. */
  findSubscriptionClaim(product: string): Promise<Claim | null>;
  /** Changes what a claim includes and when it starts and ends: for a subscription renewed or changed. */
  updateClaimTerms(
    claimId: string,
    terms: Pick<Claim, 'included' | 'startsAt' | 'endsAt'>,
  ): Promise<void>;
  /** Takes a claim back, once: a second time changes nothing. */
  revokeClaim(claimId: string, at: string, by: string | null): Promise<void>;
}

/** HK's policy with the version it was read at. */
export interface StoredPolicy {
  policy: AccessPolicy;
  version: number;
}

/**
 * HK's own policy, one for the whole platform. It belongs to no business.
 *
 * `savePolicy` runs inside EntitlementsUnitOfWork.system. `getPolicy` runs
 * inside a unit of work of either kind (ADR 0056): a use case asked from
 * inside another service's unit of work for a business reads the policy
 * there, since a system unit of work cannot open inside it. Until the
 * implementation PR, `getPolicy` too is refused outside `system`.
 */
export interface PolicyStore {
  /** Null until staff set one: the default applies. */
  getPolicy(): Promise<StoredPolicy | null>;
  /** Saves at the next version: 0 is a first save. Rejects with ENTITLEMENTS_CHANGED_MEANWHILE when the stored version is another. */
  savePolicy(policy: AccessPolicy, version: number): Promise<StoredPolicy>;
}

export interface EntitlementsClock {
  /** The server's time now, ISO 8601. Never a device's. */
  now(): string;
}

/** A change to what a business may use, or to HK's policy, for the audit trail. */
export interface EntitlementsAuditEvent {
  /** The business concerned; null for HK's policy. */
  scope: BusinessScope | null;
  /** HK staff, or null when billing or onboarding acted. */
  staffId: string | null;
  action: 'create' | 'update';
  entityType: string;
  entityId: string;
  details: Record<string, string | number | boolean | null>;
}

export interface EntitlementsAudit {
  record(event: EntitlementsAuditEvent): Promise<void>;
}
