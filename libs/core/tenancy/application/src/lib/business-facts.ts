import type { CountryPack } from '@hk/country-packs/kernel';
import type { Business } from '@hk/core/tenancy/domain';
import { toLocalDate, type Clock } from '@hk/platform/universal';
import { businessNotFound, enterBusiness, type Actor } from './entry';
import type {
  BranchRepository,
  BusinessPacks,
  BusinessRepository,
  BusinessScope,
  TenancyUnitOfWork,
  TenantRepository,
  WarehouseRepository,
} from './ports';

/**
 * The business, as the other services of core need it.
 *
 * The chart of accounts and the ledger each ask a `BusinessGate` whether a
 * person may be in the business now. Billing asks a `BusinessProfiles` for
 * its country and its time zone. The chart's and the ledger's profiles
 * need its country and its currency. These are tenancy's answers. Each has
 * the shape of the port it answers, and is given to that service where the
 * server is put together.
 *
 * Every call that reads the business runs inside the unit of work the
 * asking use case has open for it, and opens none of its own.
 */

export interface BusinessGateOptions {
  businesses: BusinessRepository;
  branches: BranchRepository;
}

export interface BusinessGateAdapter {
  /**
   * Rejects when the person may not be in the business now: while it is
   * being set up, only its owner may (TENANCY_BUSINESS_IN_SETUP).
   */
  enter(actor: Actor): Promise<void>;
  /** Whether the business has a branch with this id that is not archived. */
  branchIsOpen(branchId: string): Promise<boolean>;
}

/** The gate of the chart of accounts (`enter`, `branchIsOpen`) and of the ledger (`enter`). */
export const createBusinessGate = (
  options: BusinessGateOptions,
): BusinessGateAdapter => {
  const { businesses, branches } = options;
  return {
    enter: async (actor) => {
      await enterBusiness(businesses, actor);
    },
    branchIsOpen: async (branchId) =>
      (await branches.findById(branchId))?.status === 'active',
  };
};

export interface BusinessProfilesOptions {
  businesses: BusinessRepository;
  packs: BusinessPacks;
}

export interface BusinessProfilesAdapter {
  /**
   * The business the unit of work is open for. Rejects with
   * TENANCY_BUSINESS_NOT_FOUND when there is none.
   */
  current(): Promise<Business>;
  /**
   * What billing needs to know of a business: null when there is no such
   * business, or when the unit of work is open for another one.
   */
  profileOf(scope: BusinessScope): Promise<{
    country: string;
    timeZone: string;
    /** Its registration holds its country's tax number field (ADR 0128). */
    hasTaxNumber: boolean;
  } | null>;
  /**
   * The currencies a country's businesses keep their books in, as its pack
   * lists them. Empty for a country HK does not serve. Reads no business,
   * so it needs no unit of work.
   */
  currenciesOf(country: string): Promise<readonly string[]>;
  /**
   * The products a country's pack offers, AVAILABLE or BETA (ADR 0144): an
   * UNAVAILABLE one is left out. Empty for a country HK does not serve.
   * Reads no business, so it needs no unit of work.
   */
  productsOf(
    country: string,
  ): Promise<
    Partial<
      Readonly<Record<keyof CountryPack['products'], 'AVAILABLE' | 'BETA'>>
    >
  >;
}

export const createBusinessProfiles = (
  options: BusinessProfilesOptions,
): BusinessProfilesAdapter => {
  const { businesses, packs } = options;
  return {
    current: async () => {
      const business = await businesses.find();
      if (!business) throw businessNotFound();
      return business;
    },
    profileOf: async (scope) => {
      const business = await businesses.find();
      if (
        !business ||
        business.id !== scope.businessId ||
        business.tenantId !== scope.tenantId
      ) {
        return null;
      }
      const pack = packs.find(business.country);
      const field = pack.ok ? pack.value.business.taxIdField : null;
      const value = field === null ? undefined : business.registration[field];
      return {
        country: business.country,
        timeZone: business.timeZone,
        hasTaxNumber: typeof value === 'string' && value.trim() !== '',
      };
    },
    currenciesOf: async (country) => {
      const pack = packs.find(country);
      return pack.ok ? pack.value.currencies.functional : [];
    },
    productsOf: async (country) => {
      const pack = packs.find(country);
      if (!pack.ok) return {};
      const offered: Partial<
        Record<keyof CountryPack['products'], 'AVAILABLE' | 'BETA'>
      > = {};
      for (const [key, status] of Object.entries(pack.value.products)) {
        if (status === 'AVAILABLE' || status === 'BETA')
          offered[key as keyof CountryPack['products']] = status;
      }
      return offered;
    },
  };
};

export interface BusinessTodayOptions {
  businesses: BusinessRepository;
  clock: Clock;
}

/**
 * Today's date where the business is: "2027-01-01". At 23:30 UTC on 31
 * December it is already the new year in Douala and in Dubai (ADR 0054).
 *
 * It reads the business the unit of work is open for, so it is asked
 * inside that unit of work, and one function serves every business. It is
 * the ledger's `today`. Rejects with TENANCY_BUSINESS_NOT_FOUND when there
 * is no such business.
 */
export const createBusinessToday = (
  options: BusinessTodayOptions,
): (() => Promise<string>) => {
  const { businesses, clock } = options;
  return async () => {
    const business = await businesses.find();
    if (!business) throw businessNotFound();
    return toLocalDate(clock.now(), business.timeZone);
  };
};

export interface LocationCountsOptions {
  branches: Pick<BranchRepository, 'list'>;
  warehouses: Pick<WarehouseRepository, 'list'>;
  unitOfWork: Pick<TenancyUnitOfWork, 'tenant'>;
}

/**
 * How many branches and warehouses a business uses, as billing counts
 * them (ADR 0060): the open ones, its main branch included. An archived
 * branch or warehouse is not counted.
 *
 * It has the shape of billing's `UsageReader`. Billing asks outside any
 * unit of work; asked inside one for the same business, this joins it.
 */
export const createLocationCounts = (
  options: LocationCountsOptions,
): {
  counts(
    scope: BusinessScope,
  ): Promise<{ branches: number; warehouses: number }>;
} => ({
  counts: (scope) =>
    options.unitOfWork.tenant(scope, async () => ({
      branches: (await options.branches.list()).filter(
        (branch) => branch.status === 'active',
      ).length,
      warehouses: (await options.warehouses.list()).filter(
        (warehouse) => warehouse.status === 'active',
      ).length,
    })),
});

export interface BusinessNamesOptions {
  businesses: Pick<BusinessRepository, 'find'>;
  unitOfWork: Pick<TenancyUnitOfWork, 'tenant'>;
}

/**
 * The name a business trades under, for a message or page that names it:
 * an invite (ADR 0021). It has the shape of identity's `BusinessNames`.
 * Asked outside any unit of work, as the invite preview is, before anyone
 * has entered the business; asked inside one for the same business, it
 * joins it. Null when there is no such business. The status does not
 * matter: an owner may invite while still setting up.
 */
export const createBusinessNames = (
  options: BusinessNamesOptions,
): { nameOf(scope: BusinessScope): Promise<string | null> } => ({
  nameOf: (scope) =>
    options.unitOfWork.tenant(
      scope,
      async () => (await options.businesses.find())?.name ?? null,
    ),
});

export interface BusinessOwnershipOptions {
  tenants: Pick<TenantRepository, 'countOwnedBy'>;
  unitOfWork: Pick<TenancyUnitOfWork, 'system'>;
}

/**
 * Whether a person owns a business that is open: their account recovery
 * waits seven days, not three (ADR 0087, ADR 0090). It has the shape of
 * identity's `BusinessOwnership`. Asked outside any unit of work.
 *
 * A business cannot be closed yet, so every account a person owns counts,
 * one still being set up too: the longer wait is the safer one. When
 * closing a business exists, a closed one stops counting here.
 */
export const createBusinessOwnership = (
  options: BusinessOwnershipOptions,
): { ownsOpenBusiness(userId: string): Promise<boolean> } => ({
  ownsOpenBusiness: async (userId) =>
    (await options.unitOfWork.system(() =>
      options.tenants.countOwnedBy(userId),
    )) > 0,
});
