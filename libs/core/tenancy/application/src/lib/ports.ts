import type { Business, BusinessPack, Tenant } from '@hk/core/tenancy/domain';
import type { Result } from '@hk/platform/universal';

/** One business of one account. */
export interface BusinessScope {
  tenantId: string;
  businessId: string;
}

/**
 * Runs tenancy work as one unit, in one of two places.
 *
 * `tenant` is inside one business: a tenant transaction on the server, where
 * row-level security shows that business's row and no other's. Called
 * inside an open unit of work for the same business, it joins it.
 *
 * `system` is outside any business: for looking up an account before the
 * business exists.
 *
 * One cannot be opened inside the other.
 */
export interface TenancyUnitOfWork {
  tenant<T>(scope: BusinessScope, action: () => Promise<T>): Promise<T>;
  system<T>(action: () => Promise<T>): Promise<T>;
}

/**
 * The accounts ("tenants"). An account is the root everything hangs from,
 * so it belongs to no business: its table is global. It holds a name, its
 * owner and a count, and nothing about any business.
 *
 * `create` and `claimBusinessSlot` are called inside
 * TenancyUnitOfWork.tenant, in the same unit as the business they are for,
 * so an account never counts a business that was not created. `findById`
 * and `countOwnedBy` are called inside TenancyUnitOfWork.system.
 *
 * Every implementation passes tenantRepositoryConformance.
 */
export interface TenantRepository {
  /** Stores a new account. */
  create(tenant: Tenant): Promise<void>;
  /**
   * Counts one more business for the account, unless it already holds
   * `max`. True when the place was taken. Two claims at the same moment
   * for the last place cannot both succeed.
   */
  claimBusinessSlot(tenantId: string, max: number): Promise<boolean>;
  findById(tenantId: string): Promise<Tenant | null>;
  /** How many accounts the person owns. */
  countOwnedBy(userId: string): Promise<number>;
}

/**
 * The business of the current scope. Every implementation passes
 * businessRepositoryConformance. Calls run inside TenancyUnitOfWork.tenant.
 */
export interface BusinessRepository {
  /** Stores the business the unit of work is open for. */
  create(business: Business): Promise<void>;
  /** The business the unit of work is open for, or null. */
  find(): Promise<Business | null>;
  /**
   * Saves a changed business and returns it at its next version.
   * `business.version` is the version that was read: when the stored one
   * has moved on, or the business is gone, it rejects with
   * TENANCY_CHANGED_MEANWHILE.
   */
  update(business: Business): Promise<Business>;
}

/**
 * The country packs, by country. On the server this is the pack registry
 * (`createPackRegistry([...])`), which has this shape.
 */
export interface BusinessPacks {
  find(code: string): Result<BusinessPack>;
}

/**
 * Gives a new business its roles and its owner. On the server this is
 * core/identity's `provisionBusiness`. Called inside
 * TenancyUnitOfWork.tenant, so the business and its owner's access are
 * created together or not at all.
 */
export interface BusinessAccess {
  provisionBusiness(input: {
    scope: BusinessScope;
    ownerUserId: string;
  }): Promise<void>;
}

/** A change to a business, for its audit trail. */
export interface TenancyAuditEvent {
  actorUserId: string | null;
  action: 'create' | 'update' | 'delete';
  /** "core.business". */
  entityType: string;
  entityId: string;
  /**
   * What changed. Keys of fields and choices from fixed lists only: never a
   * registration number, which is an ID number.
   */
  details: Record<string, string | number | boolean | null | string[]>;
}

/**
 * Where changes to a business are recorded. On the server this is the
 * business's audit log (core/audit). Called inside
 * TenancyUnitOfWork.tenant, so the record commits with the change or not
 * at all.
 */
export interface TenancyAudit {
  record(scope: BusinessScope, event: TenancyAuditEvent): Promise<void>;
}
