import type {
  ClaimRepository,
  EntitlementsUnitOfWork,
  PolicyStore,
  StoredPolicy,
} from '@hk/core/entitlements/application';
import {
  ENTITLEMENT_ERRORS,
  type AccessPolicy,
  type Claim,
  type Included,
} from '@hk/core/entitlements/domain';
import {
  ScopedRepository,
  requireOpenTransaction,
  requireSystemTransaction,
  requireTenantContext,
  runWithTenantContext,
  withSystemTransaction,
  withTenantTransaction,
  type Database,
  type Row,
  type TenantTable,
} from '@hk/platform/db';
import { DomainError } from '@hk/platform/universal';
import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { EntitlementsTables } from './schema';

/**
 * Entitlements on PostgreSQL (ADR 0045).
 *
 * Claims go through ScopedRepository inside a tenant transaction. The
 * database itself keeps a product to one trial, ever, and one subscription
 * claim per business. HK's policy is one row, read and written in a system
 * transaction.
 */

const conflict = (code: string, message: string): DomainError =>
  new DomainError(code, message, { kind: 'conflict' });

const REFUSALS: Readonly<Record<string, () => DomainError>> = {
  entitlement_claims_trial_uq: () =>
    conflict(
      ENTITLEMENT_ERRORS.TRIAL_ALREADY_USED,
      'The business has tried this product before.',
    ),
  entitlement_claims_subscription_uq: () =>
    conflict(ENTITLEMENT_ERRORS.FIELD_INVALID, 'The claim exists.'),
  entitlement_claims_pkey: () =>
    conflict(ENTITLEMENT_ERRORS.FIELD_INVALID, 'The claim exists.'),
};

const refusedBy = (error: unknown): string | null => {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const { code, constraint, cause } = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (code === '23505' && typeof constraint === 'string') return constraint;
    current = cause;
  }
  return null;
};

class Rows<Table extends TenantTable> extends ScopedRepository<Table> {
  constructor(table: Table) {
    super(table);
  }
  get tx() {
    return this.transaction;
  }
  get it(): Table {
    return this.table;
  }
  where(condition?: SQL): SQL {
    return this.scope(condition);
  }
  stamp() {
    const context = requireTenantContext();
    return {
      tenantId: context.tenantId,
      businessId: context.businessId,
      createdBy: context.userId ?? null,
    };
  }
}

type ClaimRow = Row<EntitlementsTables['entitlementClaims']>;

const claimOf = (row: ClaimRow): Claim => ({
  id: row.id,
  product: row.product as Claim['product'],
  source: row.source as Claim['source'],
  included: row.included as Included,
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt.toISOString(),
  reason: row.reason,
  grantedBy: row.grantedBy,
  revokedAt: row.revokedAt === null ? null : row.revokedAt.toISOString(),
  revokedBy: row.revokedBy,
});

export class PgClaimRepository implements ClaimRepository {
  private readonly claims: Rows<EntitlementsTables['entitlementClaims']>;

  constructor(tables: EntitlementsTables) {
    this.claims = new Rows(tables.entitlementClaims);
  }

  private async select(condition?: SQL): Promise<Claim[]> {
    const table = this.claims.it;
    const rows = await this.claims.tx
      .select()
      .from(table)
      .where(this.claims.where(condition))
      .orderBy(asc(table.startsAt), asc(table.id));
    return (rows as ClaimRow[]).map(claimOf);
  }

  listClaims(): Promise<Claim[]> {
    return this.select();
  }

  async findClaim(claimId: string): Promise<Claim | null> {
    return (await this.select(eq(this.claims.it.id, claimId)))[0] ?? null;
  }

  async insertClaim(claim: Claim): Promise<void> {
    try {
      await this.claims.tx.insert(this.claims.it).values({
        ...this.claims.stamp(),
        id: claim.id,
        product: claim.product,
        source: claim.source,
        included: claim.included,
        startsAt: new Date(claim.startsAt),
        endsAt: new Date(claim.endsAt),
        reason: claim.reason,
        grantedBy: claim.grantedBy,
        revokedAt: claim.revokedAt === null ? null : new Date(claim.revokedAt),
        revokedBy: claim.revokedBy,
      });
    } catch (error) {
      const refusal = REFUSALS[refusedBy(error) ?? ''];
      if (refusal) throw refusal();
      throw error;
    }
  }

  async findSubscriptionClaim(product: string): Promise<Claim | null> {
    const table = this.claims.it;
    return (
      (
        await this.select(
          and(eq(table.source, 'SUBSCRIPTION'), eq(table.product, product)),
        )
      )[0] ?? null
    );
  }

  async updateClaimTerms(
    claimId: string,
    terms: Pick<Claim, 'included' | 'startsAt' | 'endsAt'>,
  ): Promise<void> {
    const table = this.claims.it;
    await this.claims.tx
      .update(table)
      .set({
        included: terms.included,
        startsAt: new Date(terms.startsAt),
        endsAt: new Date(terms.endsAt),
        updatedAt: sql`now()`,
        version: sql`${table.version} + 1`,
      })
      .where(this.claims.where(eq(table.id, claimId)));
  }

  async revokeClaim(
    claimId: string,
    at: string,
    by: string | null,
  ): Promise<void> {
    const table = this.claims.it;
    await this.claims.tx
      .update(table)
      .set({
        revokedAt: new Date(at),
        revokedBy: by,
        updatedAt: sql`now()`,
        version: sql`${table.version} + 1`,
      })
      .where(
        this.claims.where(and(eq(table.id, claimId), isNull(table.revokedAt))),
      );
  }
}

const POLICY_KEY = 'platform';

export class PgPolicyStore implements PolicyStore {
  constructor(private readonly tables: EntitlementsTables) {}

  async getPolicy(): Promise<StoredPolicy | null> {
    const { entitlementPolicy } = this.tables;
    // The policy has no tenant policy on it: a business's transaction
    // reads it as a system one does (ADR 0056).
    const [row] = await requireOpenTransaction()
      .select()
      .from(entitlementPolicy)
      .where(eq(entitlementPolicy.key, POLICY_KEY))
      .limit(1);
    return row
      ? {
          policy: { graceDays: row.graceDays, readOnlyDays: row.readOnlyDays },
          version: row.version,
        }
      : null;
  }

  async savePolicy(
    policy: AccessPolicy,
    version: number,
  ): Promise<StoredPolicy> {
    const { entitlementPolicy } = this.tables;
    const transaction = requireSystemTransaction();
    const stale = (): DomainError =>
      conflict(
        ENTITLEMENT_ERRORS.CHANGED_MEANWHILE,
        'Someone else changed it first.',
      );
    if (version === 0) {
      // A first save loses to one made at the same moment.
      const rows = await transaction
        .insert(entitlementPolicy)
        .values({ key: POLICY_KEY, ...policy, version: 1 })
        .onConflictDoNothing()
        .returning();
      if (rows.length === 0) throw stale();
      return { policy, version: 1 };
    }
    const rows = await transaction
      .update(entitlementPolicy)
      .set({ ...policy, version: version + 1, updatedAt: sql`now()` })
      .where(
        and(
          eq(entitlementPolicy.key, POLICY_KEY),
          eq(entitlementPolicy.version, version),
        ),
      )
      .returning();
    if (rows.length === 0) throw stale();
    return { policy, version: version + 1 };
  }
}

/**
 * The entitlements unit of work on PostgreSQL. `tenant` sets the tenant
 * context and opens a tenant transaction (or joins the one open for the
 * same business); `system` opens a transaction with no tenant.
 */
export const createPgEntitlementsUnitOfWork = (
  database: Database,
): EntitlementsUnitOfWork => ({
  tenant: (scope, action) =>
    runWithTenantContext(
      { tenantId: scope.tenantId, businessId: scope.businessId },
      () => withTenantTransaction(database, action),
    ),
  system: (action) => withSystemTransaction(database, action),
});
