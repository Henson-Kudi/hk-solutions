import {
  createAuditLog,
  type AuditLog,
  type RecordAuditInput,
} from '@hk/core/audit/application';
import { PLATFORM_AUDIT_SCOPE } from '@hk/core/audit/domain';
import {
  PgAuditStore,
  PgPlatformAuditStore,
  nodeSha256,
} from '@hk/core/audit/infra-pg';
import {
  createBilling,
  createBillingAudit,
  createChanges,
  createCharging,
  createTaxStandings,
  createUsageReader,
  type BillingOptions,
  type BillingService,
  type ChangesService,
  type ChargeTaxRates,
  type ChargingOptions,
  type ChargingService,
  type TaxStandingsService,
  type UsageReader,
} from '@hk/core/billing/application';
import {
  PgChargeRepository,
  PgCreditLedger,
  PgPaymentLog,
  PgPriceBookStore,
  PgRenewalNotes,
  PgSubscriptionRepository,
  PgTaxStandingStore,
  createPgBillingUnitOfWork,
} from '@hk/core/billing/infra-pg';
import {
  createBillingEntitlements,
  createBillingPolicy,
  createEntitlements,
  createEntitlementsAudit,
  type BillingSettings,
  type EntitlementsService,
} from '@hk/core/entitlements/application';
import {
  PgClaimRepository,
  PgPolicyStore,
  createPgEntitlementsUnitOfWork,
} from '@hk/core/entitlements/infra-pg';
import { createMemberCounts } from '@hk/core/identity/application';
import {
  PgMembershipRepository,
  createPgAccessUnitOfWork,
} from '@hk/core/identity/infra-pg';
import type { CoreTables } from '@hk/core/schema';
import {
  createBusinessProfiles,
  createLocationCounts,
} from '@hk/core/tenancy/application';
import {
  PgBranchRepository,
  PgBusinessRepository,
  PgWarehouseRepository,
  createPgTenancyUnitOfWork,
} from '@hk/core/tenancy/infra-pg';
import type { PackRegistry } from '@hk/country-packs/kernel';
import type { Database } from '@hk/platform/db';
import {
  Money,
  currencyCode,
  minorUnitsOf,
  ok,
  type Clock,
} from '@hk/platform/universal';

export interface AssembleBillingOptions {
  /** The database object every other service of core uses too. */
  database: Database;
  tables: CoreTables;
  /** The countries this deployment serves: a business's time zone and currencies. */
  packs: PackRegistry;
  clock: Clock;
  /** Makes ids: a UUID v7 generator. */
  newId: () => string;
  /** HK's own billing settings. */
  billingSettings: BillingSettings;
  /** Entitlements, when core has made them already; made here otherwise. */
  entitlements?: EntitlementsService;
  /** The audit trails, when core has made them already; made here otherwise. */
  trails?: CoreTrails;
}

/**
 * A business's audit trail and HK's platform trail, over PostgreSQL (ADR
 * 0023, ADR 0120). Both write in the transaction that is open, so a staff
 * action on a business is in both, with its change, or in neither (ADR
 * 0125).
 */
export interface CoreTrails {
  business: AuditLog;
  platform: AuditLog;
  /** Records in the platform trail: what billing and entitlements are given. */
  recordPlatform: (input: RecordAuditInput) => Promise<unknown>;
}

export const createCoreTrails = (options: {
  tables: CoreTables;
  clock: Clock;
  newId: () => string;
}): CoreTrails => {
  const { tables, clock, newId } = options;
  const common = { sha256: nodeSha256, clock, newId };
  const business = createAuditLog({
    ...common,
    store: new PgAuditStore(tables.auditEvents, tables.auditChains),
  });
  const platform = createAuditLog({
    ...common,
    store: new PgPlatformAuditStore(tables.platformAuditEvents),
  });
  return {
    business,
    platform,
    recordPlatform: (input) => platform.record(PLATFORM_AUDIT_SCOPE, input),
  };
};

export interface CoreBilling {
  billing: BillingService;
  charging: ChargingService;
  changes: ChangesService;
  /** HK's own standing for tax in each country (ADR 0127). */
  taxStandings: TaxStandingsService;
  /** What a business uses of what billing counts. */
  usage: UsageReader;
  parts: { billing: BillingOptions; charging: ChargingOptions };
}

/**
 * Billing, put together over PostgreSQL, with what it asks the other
 * services of core behind its ports (ADR 0057): entitlements for trials,
 * claims and the grace, tenancy for a business's country and time zone,
 * and what a business uses counted by the services that hold it: identity
 * its users, tenancy its places (ADR 0060).
 *
 * Core uses it, and so does core's worker for renewals (ADR 0077), which
 * needs billing and nothing else of core.
 */
export const assembleBilling = (
  options: AssembleBillingOptions,
): CoreBilling => {
  const { database, tables, packs, clock, newId } = options;
  // Billing reads the time as text.
  const now = { now: (): string => clock.now().toISOString() };

  const entitlementsStorage = {
    claims: new PgClaimRepository(tables),
    policies: new PgPolicyStore(tables),
    unitOfWork: createPgEntitlementsUnitOfWork(database),
  };
  // Each business's own audit trail: what core's worker does to a
  // subscription is recorded there too (ADR 0103). What HK's staff do also
  // goes in the platform trail (ADR 0125).
  const trails = options.trails ?? createCoreTrails({ tables, clock, newId });
  const entitlements =
    options.entitlements ??
    createEntitlements({
      ...entitlementsStorage,
      clock: now,
      newId,
      audit: createEntitlementsAudit(trails.business, trails.recordPlatform),
    });
  const audit = createBillingAudit(trails.business, trails.recordPlatform);

  const businesses = new PgBusinessRepository(tables);
  const business = createBusinessProfiles({ businesses, packs });
  const usage = createUsageReader([
    createMemberCounts({
      memberships: new PgMembershipRepository(tables),
      unitOfWork: createPgAccessUnitOfWork(database),
    }),
    createLocationCounts({
      branches: new PgBranchRepository(tables),
      warehouses: new PgWarehouseRepository(tables),
      unitOfWork: createPgTenancyUnitOfWork(database),
    }),
  ]);
  const forBilling = createBillingEntitlements({
    entitlements,
    ...entitlementsStorage,
  });
  const taxStandings = new PgTaxStandingStore(tables);
  const storage = {
    priceBooks: new PgPriceBookStore(tables),
    subscriptions: new PgSubscriptionRepository(tables),
    unitOfWork: createPgBillingUnitOfWork(database),
    renewals: new PgRenewalNotes(tables.renewals, database),
  };
  // ⚑ The standard tax on one of HK's charges, as the business's country
  // pack works it out: its default sale code, its rate on the day, its
  // rounding (ADR 0128). The pack's refusal is the answer.
  const taxRates: ChargeTaxRates = {
    standardTax: ({ country, currency, net, date }) => {
      const pack = packs.find(country);
      if (!pack.ok) return pack;
      const { tax } = pack.value;
      const taxCode = tax.defaultSaleCode;
      const calculated = tax.calculate({
        date,
        direction: 'sale',
        lines: [{ id: 'charge', net: Money.of(net, currency), taxCode }],
      });
      if (!calculated.ok) return calculated;
      return ok({
        amount: calculated.value.totalTax.amount.toFixed(
          minorUnitsOf(currencyCode(currency)),
        ),
        taxCode,
      });
    },
  };
  const billingParts: BillingOptions = {
    ...storage,
    profiles: business,
    usage,
    trials: forBilling,
    clock: now,
    newId,
    audit,
  };
  const chargingParts: ChargingOptions = {
    ...storage,
    charges: new PgChargeRepository(tables),
    credit: new PgCreditLedger(tables),
    payments: new PgPaymentLog(tables, newId),
    claims: forBilling,
    profiles: business,
    usage,
    policy: createBillingPolicy({
      entitlements,
      settings: options.billingSettings,
    }),
    clock: now,
    newId,
    audit,
    // HK's standing in the business's country decides the tax (ADR 0128).
    taxStandings,
    taxRates,
  };
  const charging = createCharging(chargingParts);
  return {
    billing: createBilling(billingParts),
    charging,
    changes: createChanges({
      ...chargingParts,
      trials: forBilling,
      charging,
    }),
    taxStandings: createTaxStandings({
      standings: taxStandings,
      // The country's own check of a tax number, from its pack.
      checks: {
        checkerOf: (country) => {
          const pack = packs.find(country);
          return pack.ok
            ? (value) => pack.value.business.taxIdValidator(value)
            : null;
        },
      },
      unitOfWork: storage.unitOfWork,
      clock: now,
      newId,
      // No business: the platform trail only.
      audit,
    }),
    usage,
    parts: { billing: billingParts, charging: chargingParts },
  };
};
