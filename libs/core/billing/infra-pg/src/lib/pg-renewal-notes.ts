import {
  BILLING_APP_ERRORS,
  type BusinessScope,
  type RenewalNote,
  type RenewalNotes,
} from '@hk/core/billing/application';
import {
  requireTenantContext,
  requireTenantTransaction,
  type Database,
} from '@hk/platform/db';
import { DomainError } from '@hk/platform/universal';
import { and, eq, sql } from 'drizzle-orm';
import type { BillingTables } from './schema';

type RenewalsTable = BillingTables['renewals'];

/**
 * The renewal notes on PostgreSQL (ADR 0077): a global table, so that
 * core's worker can find the businesses that are due.
 *
 * `noteDue` and `reschedule` run in the tenant transaction of the billing
 * change, or of the look, they go with, and refuse any business but that
 * one. `claimDue` runs on its own, for core's worker.
 */
export class PgRenewalNotes implements RenewalNotes {
  constructor(
    private readonly table: RenewalsTable,
    private readonly database: Database,
  ) {}

  /** The scope a caller names must be the business the work is running for. */
  private assertScope(scope: BusinessScope): void {
    const context = requireTenantContext();
    if (
      scope.tenantId !== context.tenantId ||
      scope.businessId !== context.businessId
    ) {
      throw new DomainError(
        BILLING_APP_ERRORS.SCOPE_MISMATCH,
        'The note is not about the business this work is running for.',
        { kind: 'invariant' },
      );
    }
  }

  async noteDue(scope: BusinessScope, dueAt: string): Promise<void> {
    this.assertScope(scope);
    const { table } = this;
    await requireTenantTransaction()
      .insert(table)
      .values({
        tenantId: scope.tenantId,
        businessId: scope.businessId,
        dueAt: new Date(dueAt),
        revision: 1,
      })
      .onConflictDoUpdate({
        target: [table.tenantId, table.businessId],
        set: {
          // A note due earlier is kept.
          dueAt: sql`least(${table.dueAt}, excluded.due_at)`,
          revision: sql`${table.revision} + 1`,
        },
      });
  }

  async claimDue(
    now: string,
    limit: number,
    leaseUntil: string,
  ): Promise<RenewalNote[]> {
    const { table } = this;
    // One statement. The CTE picks the due notes and locks them, skipping
    // those another worker is taking; the update moves them out of everyone
    // else's way until the lease ends, and moves their revision on, so that
    // a look by a worker whose lease ended saves nothing.
    const result = await this.database.drizzle.execute<{
      tenant_id: string;
      business_id: string;
      revision: number;
      was_due: Date | string;
    }>(sql`
      with due as (
        select ${table.tenantId} as tenant, ${table.businessId} as business,
          ${table.dueAt} as was_due
        from ${table}
        where ${table.dueAt} <= ${now}::timestamptz
        order by ${table.dueAt}, ${table.businessId}
        limit ${limit}
        for update skip locked
      )
      update ${table}
      set due_at = ${leaseUntil}::timestamptz, revision = ${table.revision} + 1
      from due
      where ${table.tenantId} = due.tenant and ${table.businessId} = due.business
      returning ${table.tenantId} as tenant_id, ${table.businessId} as business_id,
        ${table.revision} as revision, due.was_due as was_due`);
    return result.rows
      .map((row) => ({
        tenantId: row.tenant_id,
        businessId: row.business_id,
        dueAt: new Date(leaseUntil).toISOString(),
        revision: Number(row.revision),
        wasDue: new Date(row.was_due).toISOString(),
      }))
      .sort(
        (a, b) =>
          a.wasDue.localeCompare(b.wasDue) ||
          a.businessId.localeCompare(b.businessId),
      )
      .map(({ wasDue: _wasDue, ...note }) => note);
  }

  async reschedule(
    taken: RenewalNote,
    nextDueAt: string | null,
  ): Promise<boolean> {
    this.assertScope({
      tenantId: taken.tenantId,
      businessId: taken.businessId,
    });
    const { table } = this;
    const same = and(
      eq(table.tenantId, taken.tenantId),
      eq(table.businessId, taken.businessId),
      eq(table.revision, taken.revision),
    );
    const transaction = requireTenantTransaction();
    const changed =
      nextDueAt === null
        ? await transaction
            .delete(table)
            .where(same)
            .returning({ businessId: table.businessId })
        : await transaction
            .update(table)
            .set({
              dueAt: new Date(nextDueAt),
              revision: sql`${table.revision} + 1`,
            })
            .where(same)
            .returning({ businessId: table.businessId });
    return changed.length > 0;
  }
}
