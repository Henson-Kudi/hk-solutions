import {
  TAX_STANDING_ERRORS,
  parseTaxStanding,
  type TaxStanding,
} from '@hk/core/billing/domain';
import { DomainError, type Result } from '@hk/platform/universal';
import { BILLING_APP_ERRORS } from './billing';
import type {
  BillingAudit,
  BillingClock,
  BillingUnitOfWork,
  StaffActor,
  TaxStandingStore,
} from './ports';

/**
 * HK's own standing for tax in each country, as HK's staff set it (ADR
 * 0127). Until a country has one, HK charges no tax there.
 */

export const TAX_STANDING_USE_CASES = {
  setTaxStanding: { name: 'core.billing.set_tax_standing', offline: false },
  taxStandingsOf: { name: 'core.billing.tax_standings_of', offline: false },
} as const;

/** What HK's staff need, in HK's own admin (@hk/contracts/permissions). */
export const TAX_STANDING_PERMISSIONS = {
  manage: 'platform:tax.manage',
} as const;

/** The country's own check of a tax number, from its pack. */
export interface TaxNumberChecks {
  /**
   * Checks a tax number of the country and returns it in canonical form.
   * Null for a country this deployment does not serve. A refusal never
   * quotes the number.
   */
  checkerOf(country: string): ((value: string) => Result<string>) | null;
}

export interface TaxStandingsOptions {
  standings: TaxStandingStore;
  checks: TaxNumberChecks;
  unitOfWork: BillingUnitOfWork;
  clock: BillingClock;
  /** Makes standing ids: a UUID v7 generator in production. */
  newId: () => string;
  /** The platform trail: every standing set is recorded there. */
  audit: BillingAudit;
}

export interface TaxStandingsService {
  /**
   * Records HK's standing in a country, from `from` (now when absent) on.
   * Needs `platform:tax.manage`. Refused with BILLING_TAX_STANDING_INVALID
   * as parseTaxStanding refuses, with BILLING_TAX_STANDING_COUNTRY_NOT_SERVED
   * for a country this deployment does not serve, and with
   * BILLING_TAX_STANDING_EXISTS when the country has one from that instant.
   */
  setTaxStanding(input: {
    staff: StaffActor;
    country: string;
    kind: unknown;
    taxNumber?: unknown;
    from?: unknown;
  }): Promise<TaxStanding>;

  /** Every standing of a country, the earliest first. Needs `platform:tax.manage`. */
  taxStandingsOf(input: {
    staff: StaffActor;
    country: string;
  }): Promise<TaxStanding[]>;
}

const denied = (): DomainError =>
  new DomainError(
    BILLING_APP_ERRORS.ACCESS_DENIED,
    'You do not have access to do this.',
    { kind: 'forbidden' },
  );

const notServed = (): DomainError =>
  new DomainError(
    TAX_STANDING_ERRORS.COUNTRY_NOT_SERVED,
    'This country is not served here.',
    { kind: 'not-found' },
  );

export const createTaxStandings = (
  options: TaxStandingsOptions,
): TaxStandingsService => {
  const { standings, checks, unitOfWork, clock, newId, audit } = options;

  const allowed = (staff: StaffActor): void => {
    if (!staff.permissions.includes(TAX_STANDING_PERMISSIONS.manage)) {
      throw denied();
    }
  };

  const checkerOf = (country: string) => {
    const checker = checks.checkerOf(country);
    if (!checker) throw notServed();
    return checker;
  };

  return {
    setTaxStanding: async ({ staff, country, kind, taxNumber, from }) => {
      allowed(staff);
      const taxNumberOf = checkerOf(country);
      const now = clock.now();
      const read = parseTaxStanding(
        { country, kind, taxNumber, from },
        { now, taxNumberOf },
      );
      if (!read.ok) throw read.error;
      const standing: TaxStanding = {
        ...read.value,
        id: newId(),
        setBy: staff.staffId,
        setAt: now,
      };
      return unitOfWork.system(async () => {
        await standings.insertStanding(standing);
        await audit.record({
          scope: null,
          actorId: staff.staffId,
          actorType: 'staff',
          action: 'create',
          entityType: 'core.tax_standing',
          entityId: standing.id,
          // Never HK's tax number: it is an ID number.
          details: {
            country: standing.country,
            kind: standing.kind,
            from: standing.from,
          },
        });
        return standing;
      });
    },

    taxStandingsOf: async ({ staff, country }) => {
      allowed(staff);
      checkerOf(country);
      return unitOfWork.system(() => standings.standingsOf(country));
    },
  };
};
