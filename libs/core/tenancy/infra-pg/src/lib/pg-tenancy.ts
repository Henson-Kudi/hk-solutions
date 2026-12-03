import type {
  BusinessRepository,
  TenancyUnitOfWork,
  TenantRepository,
} from '@hk/core/tenancy/application';
import {
  TENANCY_ERRORS,
  type AccountingBasis,
  type Business,
  type BusinessSetupStep,
  type BusinessStatus,
  type Tenant,
} from '@hk/core/tenancy/domain';
import {
  ScopedRepository,
  requireSystemTransaction,
  requireTenantContext,
  requireTenantTransaction,
  runWithTenantContext,
  withSystemTransaction,
  withTenantTransaction,
  type Database,
  type Row,
} from '@hk/platform/db';
import { DomainError, isDomainError } from '@hk/platform/universal';
import { and, eq, lt, sql } from 'drizzle-orm';
import type { TenancyTables } from './schema';

/**
 * Tenancy repositories on PostgreSQL.
 *
 * A business goes through ScopedRepository, inside a tenant transaction:
 * row-level security shows it its own row and no other. An account is a
 * global table: written inside the tenant transaction that creates one of
 * its businesses, read inside a system transaction.
 */

const wrongPlace = (what: string): DomainError =>
  new DomainError(
    'TENANCY_SCOPE_MISMATCH',
    `${what} can only be written for the account this work is running for.`,
    { kind: 'invariant' },
  );

export class PgTenantRepository implements TenantRepository {
  constructor(private readonly tables: TenancyTables) {}

  async create(tenant: Tenant): Promise<void> {
    const transaction = requireTenantTransaction();
    // Written with the account's first business, and only for that
    // account: a business's transaction cannot create someone else's.
    if (requireTenantContext().tenantId !== tenant.id) {
      throw wrongPlace('An account');
    }
    await transaction.insert(this.tables.tenants).values({
      id: tenant.id,
      name: tenant.name,
      ownerUserId: tenant.ownerUserId,
      businessCount: tenant.businessCount,
      openedAt: new Date(tenant.createdAt),
    });
  }

  async claimBusinessSlot(tenantId: string, max: number): Promise<boolean> {
    const { tenants } = this.tables;
    const transaction = requireTenantTransaction();
    if (requireTenantContext().tenantId !== tenantId) {
      throw wrongPlace('A place in an account');
    }
    // One statement: the check and the count move together, and the row is
    // locked until the transaction ends. Two claims for the last place
    // cannot both succeed.
    const rows = await transaction
      .update(tenants)
      .set({
        businessCount: sql`${tenants.businessCount} + 1`,
        updatedAt: sql`now()`,
      })
      .where(and(eq(tenants.id, tenantId), lt(tenants.businessCount, max)))
      .returning({ id: tenants.id });
    return rows.length > 0;
  }

  async findById(tenantId: string): Promise<Tenant | null> {
    const { tenants } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    const row = rows[0];
    return row
      ? {
          id: row.id,
          name: row.name,
          ownerUserId: row.ownerUserId,
          businessCount: row.businessCount,
          createdAt: row.openedAt.toISOString(),
        }
      : null;
  }

  async countOwnedBy(userId: string): Promise<number> {
    const { tenants } = this.tables;
    const rows = await requireSystemTransaction()
      .select({ n: sql<number>`count(*)::int` })
      .from(tenants)
      .where(eq(tenants.ownerUserId, userId));
    return rows[0]?.n ?? 0;
  }
}

type BusinessesTable = TenancyTables['businesses'];

const toBusiness = (row: Row<BusinessesTable>): Business => ({
  id: row.id,
  tenantId: row.tenantId,
  country: row.country as Business['country'],
  name: row.name,
  legalName: row.legalName,
  legalForm: row.legalForm,
  currency: row.currency,
  timeZone: row.timeZone,
  fiscalYearStartMonth: row.fiscalYearStartMonth,
  accountingBasis: row.accountingBasis as AccountingBasis,
  registration: row.registration as Record<string, string>,
  status: row.status as BusinessStatus,
  setupStepsDone: row.setupStepsDone as BusinessSetupStep[],
  createdAt: row.registeredAt.toISOString(),
  version: row.version,
});

class BusinessRows extends ScopedRepository<BusinessesTable> {
  constructor(table: BusinessesTable) {
    super(table);
  }

  /** The row of the business this work is running for. */
  own = () => this.findById(requireTenantContext().businessId);

  add = (business: Business) =>
    this.insert({
      id: business.id,
      name: business.name,
      legalName: business.legalName,
      country: business.country,
      legalForm: business.legalForm,
      currency: business.currency,
      timeZone: business.timeZone,
      fiscalYearStartMonth: business.fiscalYearStartMonth,
      accountingBasis: business.accountingBasis,
      registration: { ...business.registration },
      status: business.status,
      setupStepsDone: [...business.setupStepsDone],
      registeredAt: new Date(business.createdAt),
    });

  // The country and when it was registered are not in the patch: an update
  // cannot move them.
  change = (business: Business) =>
    this.update(business.id, business.version, {
      name: business.name,
      legalName: business.legalName,
      legalForm: business.legalForm,
      currency: business.currency,
      timeZone: business.timeZone,
      fiscalYearStartMonth: business.fiscalYearStartMonth,
      accountingBasis: business.accountingBasis,
      registration: { ...business.registration },
      status: business.status,
      setupStepsDone: [...business.setupStepsDone],
    });
}

export class PgBusinessRepository implements BusinessRepository {
  private readonly rows: BusinessRows;

  constructor(tables: TenancyTables) {
    this.rows = new BusinessRows(tables.businesses);
  }

  async create(business: Business): Promise<void> {
    const context = requireTenantContext();
    // The row can only be the business this work is running for. The
    // database checks the same (id = business_id, and row-level security).
    if (
      business.id !== context.businessId ||
      business.tenantId !== context.tenantId
    ) {
      throw wrongPlace('A business');
    }
    await this.rows.add(business);
  }

  async find(): Promise<Business | null> {
    const row = await this.rows.own();
    return row ? toBusiness(row) : null;
  }

  async update(business: Business): Promise<Business> {
    try {
      return toBusiness(await this.rows.change(business));
    } catch (error) {
      if (
        isDomainError(error) &&
        (error.code === 'ROW_STALE_VERSION' || error.code === 'ROW_NOT_FOUND')
      ) {
        throw new DomainError(
          TENANCY_ERRORS.CHANGED_MEANWHILE,
          'It was changed by someone else. Read it again and retry.',
          { kind: 'conflict' },
        );
      }
      throw error;
    }
  }
}

/**
 * The tenancy unit of work on PostgreSQL. `tenant` sets the tenant context
 * and opens a tenant transaction (or joins the one open for the same
 * business); `system` opens a transaction with no tenant.
 */
export const createPgTenancyUnitOfWork = (
  database: Database,
): TenancyUnitOfWork => ({
  tenant: (scope, action) =>
    runWithTenantContext(
      { tenantId: scope.tenantId, businessId: scope.businessId },
      () => withTenantTransaction(database, action),
    ),
  system: (action) => withSystemTransaction(database, action),
});
