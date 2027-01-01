import {
  TENANCY_ERRORS,
  type Branch,
  type Business,
  type RegistrationNumber,
  type SettingLayer,
  type Tenant,
  type Warehouse,
} from '@hk/core/tenancy/domain';
import { DomainError } from '@hk/platform/universal';
import type {
  BranchRepository,
  BusinessAccess,
  BusinessRepository,
  BusinessScope,
  RegistrationIndex,
  SettingsRepository,
  SharedRegistration,
  TenancyAudit,
  TenancyAuditEvent,
  TenancyUnitOfWork,
  TenantRepository,
  WarehouseRepository,
} from './ports';

/**
 * In-memory tenancy storage, for tests and local tools.
 *
 * It keeps the same wall the database does. A business can be reached only
 * inside `unitOfWork.tenant`, and only the one that unit of work is open
 * for. Accounts are written inside a business's unit of work and looked up
 * outside any, as on the server. Code that reaches across fails here too.
 */

const keyOf = (scope: BusinessScope): string =>
  `${scope.tenantId}/${scope.businessId}`;

const outside = (what: string): DomainError =>
  new DomainError(
    'TRANSACTION_MISSING',
    `${what} was used in the wrong place.`,
    {
      kind: 'invariant',
    },
  );

const stale = (): DomainError =>
  new DomainError(
    TENANCY_ERRORS.CHANGED_MEANWHILE,
    'It was changed by someone else. Read it again and retry.',
    { kind: 'conflict' },
  );

interface State {
  tenants: Tenant[];
  businesses: Record<string, Business>;
  branches: Record<string, Branch[]>;
  warehouses: Record<string, Warehouse[]>;
  settings: Record<string, Record<string, SettingLayer>>;
  /** By business: its country and ID numbers, as the index mirrors them. */
  registrations: Record<
    string,
    { scope: BusinessScope; country: string; numbers: RegistrationNumber[] }
  >;
}

export interface InMemoryTenancyStore {
  tenants: TenantRepository;
  businesses: BusinessRepository;
  branches: BranchRepository;
  warehouses: WarehouseRepository;
  settings: SettingsRepository;
  registrationIndex: RegistrationIndex;
  unitOfWork: TenancyUnitOfWork;
}

export const createInMemoryTenancyStore = (): InMemoryTenancyStore => {
  let state: State = {
    tenants: [],
    businesses: {},
    branches: {},
    warehouses: {},
    settings: {},
    registrations: {},
  };
  /** Where the running code is: a business, outside any, or nowhere. */
  let place:
    { kind: 'tenant'; scope: BusinessScope } | { kind: 'system' } | null = null;

  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const inTenant = (what: string): BusinessScope => {
    if (place?.kind !== 'tenant') throw outside(what);
    return place.scope;
  };
  const inSystem = (what: string): void => {
    if (place?.kind !== 'system') throw outside(what);
  };

  const tenants: TenantRepository = {
    create: async (tenant) => {
      // An account is written with its first business, for that account only.
      const scope = inTenant('tenants.create');
      if (
        scope.tenantId !== tenant.id ||
        state.tenants.some((item) => item.id === tenant.id)
      ) {
        throw outside('tenants.create');
      }
      state.tenants.push(copy(tenant));
    },
    claimBusinessSlot: async (tenantId, max) => {
      const scope = inTenant('tenants.claimBusinessSlot');
      if (scope.tenantId !== tenantId) {
        throw outside('tenants.claimBusinessSlot');
      }
      const tenant = state.tenants.find((item) => item.id === tenantId);
      if (!tenant || tenant.businessCount >= max) return false;
      tenant.businessCount += 1;
      return true;
    },
    findById: async (tenantId) => {
      inSystem('tenants.findById');
      return copy(state.tenants.find((item) => item.id === tenantId) ?? null);
    },
    countOwnedBy: async (userId) => {
      inSystem('tenants.countOwnedBy');
      return state.tenants.filter((item) => item.ownerUserId === userId).length;
    },
  };

  const businesses: BusinessRepository = {
    create: async (business) => {
      const scope = inTenant('businesses.create');
      // The row can only be the business the unit of work is open for.
      if (
        business.id !== scope.businessId ||
        business.tenantId !== scope.tenantId ||
        state.businesses[keyOf(scope)]
      ) {
        throw outside('businesses.create');
      }
      state.businesses[keyOf(scope)] = copy(business);
    },
    find: async () =>
      copy(state.businesses[keyOf(inTenant('businesses.find'))] ?? null),
    update: async (business) => {
      const key = keyOf(inTenant('businesses.update'));
      const current = state.businesses[key];
      if (
        !current ||
        current.id !== business.id ||
        current.version !== business.version
      ) {
        throw stale();
      }
      const next: Business = {
        ...copy(business),
        // What a business is in never changes.
        tenantId: current.tenantId,
        country: current.country,
        createdAt: current.createdAt,
        version: business.version + 1,
      };
      state.businesses[key] = next;
      return copy(next);
    },
  };

  const taken = (code: string, what: string): DomainError =>
    new DomainError(code, `The business already has ${what}.`, {
      kind: 'conflict',
    });

  /** Refuses a name (whatever the case) or a code another item already has. */
  const mustBeFree = (
    all: readonly { id: string; name: string; code: string }[],
    item: { id: string; name: string; code: string },
    codes: { name: string; code: string },
    what: string,
  ): void => {
    const others = all.filter((other) => other.id !== item.id);
    if (
      others.some(
        (other) => other.name.toLowerCase() === item.name.toLowerCase(),
      )
    ) {
      throw taken(codes.name, `a ${what} with this name`);
    }
    if (others.some((other) => other.code === item.code)) {
      throw taken(codes.code, `a ${what} with this code`);
    }
  };

  const byName = (a: { name: string }, b: { name: string }): number =>
    a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1;

  const branchesOf = (what: string): Branch[] =>
    (state.branches[keyOf(inTenant(what))] ??= []);
  const BRANCH_TAKEN = {
    name: TENANCY_ERRORS.BRANCH_NAME_TAKEN,
    code: TENANCY_ERRORS.BRANCH_CODE_TAKEN,
  };

  const branches: BranchRepository = {
    list: async () =>
      copy(
        [...branchesOf('branches.list')].sort((a, b) =>
          a.isMain === b.isMain ? byName(a, b) : a.isMain ? -1 : 1,
        ),
      ),
    findById: async (branchId) =>
      copy(
        branchesOf('branches.findById').find((item) => item.id === branchId) ??
          null,
      ),
    create: async (branch) => {
      const all = branchesOf('branches.create');
      if (
        all.some((item) => item.id === branch.id) ||
        (branch.isMain && all.some((item) => item.isMain))
      ) {
        throw outside('branches.create');
      }
      mustBeFree(all, branch, BRANCH_TAKEN, 'branch');
      all.push(copy(branch));
    },
    update: async (branch) => {
      const all = branchesOf('branches.update');
      const index = all.findIndex((item) => item.id === branch.id);
      const current = all[index];
      if (!current || current.version !== branch.version) throw stale();
      mustBeFree(all, branch, BRANCH_TAKEN, 'branch');
      const next: Branch = {
        ...copy(branch),
        // What a branch is in never changes.
        isMain: current.isMain,
        createdAt: current.createdAt,
        version: branch.version + 1,
      };
      all[index] = next;
      return copy(next);
    },
  };

  const warehousesOf = (what: string): Warehouse[] =>
    (state.warehouses[keyOf(inTenant(what))] ??= []);
  const WAREHOUSE_TAKEN = {
    name: TENANCY_ERRORS.WAREHOUSE_NAME_TAKEN,
    code: TENANCY_ERRORS.WAREHOUSE_CODE_TAKEN,
  };

  const warehouses: WarehouseRepository = {
    list: async () => copy([...warehousesOf('warehouses.list')].sort(byName)),
    findById: async (warehouseId) =>
      copy(
        warehousesOf('warehouses.findById').find(
          (item) => item.id === warehouseId,
        ) ?? null,
      ),
    create: async (warehouse) => {
      const all = warehousesOf('warehouses.create');
      if (all.some((item) => item.id === warehouse.id)) {
        throw outside('warehouses.create');
      }
      mustBeFree(all, warehouse, WAREHOUSE_TAKEN, 'warehouse');
      all.push(copy(warehouse));
    },
    update: async (warehouse) => {
      const all = warehousesOf('warehouses.update');
      const index = all.findIndex((item) => item.id === warehouse.id);
      const current = all[index];
      if (!current || current.version !== warehouse.version) throw stale();
      mustBeFree(all, warehouse, WAREHOUSE_TAKEN, 'warehouse');
      const next: Warehouse = {
        ...copy(warehouse),
        // A warehouse does not move between branches.
        branchId: current.branchId,
        createdAt: current.createdAt,
        version: warehouse.version + 1,
      };
      all[index] = next;
      return copy(next);
    },
  };

  const settingsOf = (what: string): Record<string, SettingLayer> =>
    (state.settings[keyOf(inTenant(what))] ??= {});
  const layerKey = (key: string, branchId: string | null): string =>
    `${key}|${branchId ?? ''}`;

  const settings: SettingsRepository = {
    read: async (key, branchId) =>
      copy(settingsOf('settings.read')[layerKey(key, branchId)] ?? null),
    write: async (key, branchId, layer) => {
      settingsOf('settings.write')[layerKey(key, branchId)] = copy(layer);
    },
    remove: async (key, branchId) => {
      const all = settingsOf('settings.remove');
      const name = layerKey(key, branchId);
      if (!(name in all)) return false;
      delete all[name];
      return true;
    },
    // One unit of work runs at a time here, so there is nobody to keep out.
    // It still has to be called in the right place.
    lock: async () => {
      inTenant('settings.lock');
    },
  };

  const registrationIndex: RegistrationIndex = {
    replace: async ({ country, numbers }) => {
      const scope = inTenant('registrationIndex.replace');
      state.registrations[keyOf(scope)] = {
        scope: { ...scope },
        country,
        numbers: copy([...numbers]),
      };
    },
    shared: async () => {
      inSystem('registrationIndex.shared');
      const groups = new Map<string, SharedRegistration>();
      for (const { scope, country, numbers } of Object.values(
        state.registrations,
      )) {
        for (const { field, value } of numbers) {
          const key = JSON.stringify([country, field, value]);
          const group = groups.get(key) ?? { country, field, businesses: [] };
          group.businesses.push({ ...scope });
          groups.set(key, group);
        }
      }
      const order = (a: BusinessScope, b: BusinessScope): number =>
        a.tenantId === b.tenantId
          ? a.businessId.localeCompare(b.businessId)
          : a.tenantId.localeCompare(b.tenantId);
      return [...groups.values()]
        .filter(
          (group) =>
            new Set(group.businesses.map((item) => item.tenantId)).size > 1,
        )
        .map((group) => ({
          ...group,
          businesses: [...group.businesses].sort(order),
        }))
        .sort(
          (a, b) =>
            a.country.localeCompare(b.country) ||
            a.field.localeCompare(b.field) ||
            order(
              a.businesses[0] as BusinessScope,
              b.businesses[0] as BusinessScope,
            ),
        );
    },
  };

  const run = async <T>(
    next: NonNullable<typeof place>,
    action: () => Promise<T>,
  ): Promise<T> => {
    if (place) {
      const same =
        place.kind === next.kind &&
        (place.kind === 'system' ||
          (next.kind === 'tenant' && keyOf(place.scope) === keyOf(next.scope)));
      if (!same) {
        throw new DomainError(
          'TRANSACTION_KIND_MISMATCH',
          'A unit of work for another place is already open.',
          { kind: 'invariant' },
        );
      }
      // Joins the unit of work already open.
      return action();
    }
    const before = copy(state);
    place = next;
    try {
      return await action();
    } catch (error) {
      // Like a transaction: nothing the failed action did remains.
      state = before;
      throw error;
    } finally {
      place = null;
    }
  };

  return {
    tenants,
    businesses,
    branches,
    warehouses,
    settings,
    registrationIndex,
    unitOfWork: {
      tenant: (scope, action) => run({ kind: 'tenant', scope }, action),
      system: (action) => run({ kind: 'system' }, action),
    },
  };
};

/** A stand-in for identity's provisioning that remembers its calls, FOR TESTS. */
export const createRecordingBusinessAccess = (): BusinessAccess & {
  provisioned: { scope: BusinessScope; ownerUserId: string }[];
} => {
  const provisioned: { scope: BusinessScope; ownerUserId: string }[] = [];
  return {
    provisioned,
    provisionBusiness: async (input) => {
      provisioned.push({ scope: input.scope, ownerUserId: input.ownerUserId });
    },
  };
};

/** An audit sink that remembers what it was given, FOR TESTS. */
export const createRecordingTenancyAudit = (): TenancyAudit & {
  events: (TenancyAuditEvent & { scope: BusinessScope })[];
} => {
  const events: (TenancyAuditEvent & { scope: BusinessScope })[] = [];
  return {
    events,
    record: async (scope, event) => {
      events.push({ ...event, scope });
    },
  };
};
