import {
  TENANCY_ERRORS,
  type Business,
  type Tenant,
} from '@hk/core/tenancy/domain';
import { DomainError } from '@hk/platform/universal';
import type {
  BusinessAccess,
  BusinessRepository,
  BusinessScope,
  TenancyAudit,
  TenancyAuditEvent,
  TenancyUnitOfWork,
  TenantRepository,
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
}

export interface InMemoryTenancyStore {
  tenants: TenantRepository;
  businesses: BusinessRepository;
  unitOfWork: TenancyUnitOfWork;
}

export const createInMemoryTenancyStore = (): InMemoryTenancyStore => {
  let state: State = { tenants: [], businesses: {} };
  /** Where the running code is: a business, outside any, or nowhere. */
  let place:
    | { kind: 'tenant'; scope: BusinessScope }
    | { kind: 'system' }
    | null = null;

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
