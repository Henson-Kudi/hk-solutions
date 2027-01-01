import type {
  Branch,
  Business,
  BusinessPack,
  RegistrationNumber,
  SettingLayer,
  Tenant,
  Warehouse,
} from '@hk/core/tenancy/domain';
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
 * The branches of the current business. Every implementation passes
 * branchRepositoryConformance. Calls run inside TenancyUnitOfWork.tenant.
 */
export interface BranchRepository {
  /** Every branch, archived ones included: the main one first, then by name. */
  list(): Promise<Branch[]>;
  findById(branchId: string): Promise<Branch | null>;
  /**
   * Stores a branch. Rejects with TENANCY_BRANCH_NAME_TAKEN or
   * TENANCY_BRANCH_CODE_TAKEN when the business already has one with that
   * name (whatever the case) or code, and refuses a second main branch.
   */
  create(branch: Branch): Promise<void>;
  /**
   * Saves a changed branch and returns it at its next version, or rejects
   * with TENANCY_CHANGED_MEANWHILE when the stored one has moved on. The
   * same name and code rules as `create`. Whether it is the main branch,
   * and when it was created, never change.
   */
  update(branch: Branch): Promise<Branch>;
}

/**
 * The register of warehouses of the current business. Every implementation
 * passes warehouseRepositoryConformance. Calls run inside
 * TenancyUnitOfWork.tenant.
 */
export interface WarehouseRepository {
  /** Every warehouse, archived ones included, by name. */
  list(): Promise<Warehouse[]>;
  findById(warehouseId: string): Promise<Warehouse | null>;
  /**
   * Stores a warehouse. Rejects with TENANCY_WAREHOUSE_NAME_TAKEN or
   * TENANCY_WAREHOUSE_CODE_TAKEN when the business already has one with
   * that name (whatever the case) or code.
   */
  create(warehouse: Warehouse): Promise<void>;
  /**
   * As BranchRepository.update. The branch a warehouse belongs to never
   * changes.
   */
  update(warehouse: Warehouse): Promise<Warehouse>;
}

/**
 * The stored layers of the current business's settings: for each setting,
 * what the business chose, and what each branch chose instead. Every
 * implementation passes settingsRepositoryConformance. Calls run inside
 * TenancyUnitOfWork.tenant.
 *
 * `branchId` null is the business's own layer.
 */
export interface SettingsRepository {
  /** The layer, or null when nothing is stored for it. */
  read(key: string, branchId: string | null): Promise<SettingLayer | null>;
  /** Stores the layer, replacing the one that was there. */
  write(
    key: string,
    branchId: string | null,
    layer: SettingLayer,
  ): Promise<void>;
  /** Removes the layer. False when there was none. */
  remove(key: string, branchId: string | null): Promise<boolean>;
  /**
   * Makes every other change to this setting of this business wait until
   * the unit of work ends. A change reads a layer, alters it and writes it
   * back; without this, two changes at once would lose one's fields.
   */
  lock(key: string): Promise<void>;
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
  /** "core.business", "core.branch", "core.warehouse" or "core.setting". */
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

/** An ID number found in businesses of more than one account (ADR 0141). */
export interface SharedRegistration {
  /** The pack's country: the same field in two countries is never compared. */
  country: string;
  /** The field's key: "niu". Never its value. */
  field: string;
  /** Every business that holds it, of two accounts or more. */
  businesses: BusinessScope[];
}

/**
 * Which businesses hold the same ID number, across every account, for HK's
 * staff to review (ADR 0141). Row-level security hides each business's
 * registration from the others, so the numbers are mirrored here: as keyed
 * fingerprints, never as numbers, with the least that finds them again.
 *
 * `replace` is called inside TenancyUnitOfWork.tenant, in the same unit as
 * the business it mirrors, so the two cannot disagree; it writes only that
 * business's lines. `shared` is called inside TenancyUnitOfWork.system.
 *
 * Every implementation passes registrationIndexConformance.
 */
export interface RegistrationIndex {
  /** Sets the current business's ID numbers, in place of those it had. */
  replace(input: {
    country: string;
    numbers: readonly RegistrationNumber[];
  }): Promise<void>;
  /**
   * The numbers held by businesses of two accounts or more. A number
   * repeated only within one account is the owner's own warning (ADR 0139),
   * not this. Ordered by country, field, then account and business.
   */
  shared(): Promise<SharedRegistration[]>;
}
