import type { FileCleanups } from '@hk/core/files/application';
import type {
  FileCleanup,
  FileCleanupReason,
  FileScope,
} from '@hk/core/files/domain';
import {
  requireTenantContext,
  requireTenantTransaction,
  type Database,
} from '@hk/platform/db';
import { DomainError } from '@hk/platform/universal';
import { and, eq, sql } from 'drizzle-orm';
import type { FileCleanupsTable } from './schema';

/**
 * The clean-up notes on PostgreSQL (ADR 0074): a global table, so that core's
 * worker can find them across businesses.
 *
 * `schedule` and `cancel` run in the tenant transaction of the record change
 * they go with, and refuse any business but that one: a note can never be
 * about another business's file. `claimDue` and `retryAt` run on their own,
 * for core's worker.
 */
export class PgFileCleanups implements FileCleanups {
  constructor(
    private readonly table: FileCleanupsTable,
    private readonly database: Database,
  ) {}

  /** The scope a caller names must be the business the work is running for. */
  private assertScope(scope: FileScope): void {
    const context = requireTenantContext();
    if (
      scope.tenantId !== context.tenantId ||
      scope.businessId !== context.businessId
    ) {
      throw new DomainError(
        'FILE_SCOPE_MISMATCH',
        'The file scope is not the business this work is running for.',
        { kind: 'invariant' },
      );
    }
  }

  async schedule(
    scope: FileScope,
    entry: { fileId: string; reason: FileCleanupReason; dueAt: string },
  ): Promise<void> {
    this.assertScope(scope);
    const { table } = this;
    await requireTenantTransaction()
      .insert(table)
      .values({
        fileId: entry.fileId,
        tenantId: scope.tenantId,
        businessId: scope.businessId,
        reason: entry.reason,
        dueAt: new Date(entry.dueAt),
        attempts: 0,
      })
      .onConflictDoUpdate({
        target: table.fileId,
        set: {
          reason: entry.reason,
          dueAt: new Date(entry.dueAt),
          attempts: 0,
        },
        // A file id is one business's: never move a note to another.
        setWhere: and(
          eq(table.tenantId, scope.tenantId),
          eq(table.businessId, scope.businessId),
        ),
      });
  }

  async cancel(scope: FileScope, fileId: string): Promise<void> {
    this.assertScope(scope);
    const { table } = this;
    await requireTenantTransaction()
      .delete(table)
      .where(
        and(
          eq(table.fileId, fileId),
          eq(table.tenantId, scope.tenantId),
          eq(table.businessId, scope.businessId),
        ),
      );
  }

  async claimDue(
    now: string,
    limit: number,
    leaseUntil: string,
  ): Promise<FileCleanup[]> {
    const { table } = this;
    // One statement. The CTE picks the due notes and locks them, skipping
    // those another worker is taking; the update moves them out of everyone
    // else's way until the lease ends, and says when each was due.
    const result = await this.database.drizzle.execute<{
      file_id: string;
      tenant_id: string;
      business_id: string;
      reason: string;
      attempts: number;
      was_due: Date | string;
    }>(sql`
      with due as (
        select ${table.fileId} as id, ${table.dueAt} as was_due
        from ${table}
        where ${table.dueAt} <= ${now}::timestamptz
        order by ${table.dueAt}, ${table.fileId}
        limit ${limit}
        for update skip locked
      )
      update ${table}
      set due_at = ${leaseUntil}::timestamptz
      from due
      where ${table.fileId} = due.id
      returning ${table.fileId} as file_id, ${table.tenantId} as tenant_id,
        ${table.businessId} as business_id, ${table.reason} as reason,
        ${table.attempts} as attempts, due.was_due as was_due`);
    return result.rows
      .map((row) => ({
        fileId: row.file_id,
        tenantId: row.tenant_id,
        businessId: row.business_id,
        reason: row.reason as FileCleanupReason,
        dueAt: new Date(row.was_due).toISOString(),
        attempts: Number(row.attempts),
      }))
      .sort(
        (a, b) =>
          a.dueAt.localeCompare(b.dueAt) || a.fileId.localeCompare(b.fileId),
      );
  }

  async retryAt(fileId: string, dueAt: string): Promise<void> {
    const { table } = this;
    await this.database.drizzle
      .update(table)
      .set({ dueAt: new Date(dueAt), attempts: sql`${table.attempts} + 1` })
      .where(eq(table.fileId, fileId));
  }
}
