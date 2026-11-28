import type { SettingsRepository } from '@hk/core/tenancy/application';
import type { SettingLayer } from '@hk/core/tenancy/domain';
import { ScopedRepository, requireTenantContext } from '@hk/platform/db';
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { TenancyTables } from './schema';

/**
 * Settings on PostgreSQL: one row per stored layer.
 *
 * It goes through ScopedRepository, inside a tenant transaction: every
 * query is filtered by the business in the tenant context, and row-level
 * security refuses anything else.
 */

type SettingsTable = TenancyTables['settings'];

class SettingRows extends ScopedRepository<SettingsTable> {
  constructor(
    table: SettingsTable,
    private readonly newId: () => string,
  ) {
    super(table);
  }

  /** The business's own layer has no branch; a branch's layer names it. */
  private layer(key: string, branchId: string | null): SQL | undefined {
    return and(
      eq(this.table.key, key),
      branchId === null
        ? isNull(this.table.branchId)
        : eq(this.table.branchId, branchId),
    );
  }

  async read(key: string, branchId: string | null) {
    return (await this.find(this.layer(key, branchId), { limit: 1 }))[0];
  }

  async write(
    key: string,
    branchId: string | null,
    values: SettingLayer,
  ): Promise<void> {
    const context = requireTenantContext();
    // Update first, insert when there was nothing: the two unique indexes
    // (one for business layers, one for branch layers) cannot both be named
    // in a single upsert.
    const updated = await this.transaction
      .update(this.table)
      .set({
        values: { ...values },
        updatedAt: sql`now()`,
        version: sql`${this.table.version} + 1`,
      })
      .where(this.scope(this.layer(key, branchId)))
      .returning({ id: this.table.id });
    if (updated.length > 0) return;
    await this.transaction.insert(this.table).values({
      id: this.newId(),
      tenantId: context.tenantId,
      businessId: context.businessId,
      createdBy: context.userId ?? null,
      branchId,
      key,
      values: { ...values },
    });
  }

  async drop(key: string, branchId: string | null): Promise<boolean> {
    const rows = await this.transaction
      .delete(this.table)
      .where(this.scope(this.layer(key, branchId)))
      .returning({ id: this.table.id });
    return rows.length > 0;
  }

  async lock(key: string): Promise<void> {
    const context = requireTenantContext();
    // There may be no row to lock yet, so the lock is on the setting's name
    // within its business. It is held until the transaction ends.
    const name = `tenancy:setting:${context.businessId}:${key}`;
    await this.transaction.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`,
    );
  }
}

export class PgSettingsRepository implements SettingsRepository {
  private readonly rows: SettingRows;

  /** `newId` makes row ids: a UUID v7 generator in production. */
  constructor(tables: TenancyTables, newId: () => string) {
    this.rows = new SettingRows(tables.settings, newId);
  }

  async read(key: string, branchId: string | null) {
    const row = await this.rows.read(key, branchId);
    return row ? (row.values as SettingLayer) : null;
  }

  write(
    key: string,
    branchId: string | null,
    layer: SettingLayer,
  ): Promise<void> {
    return this.rows.write(key, branchId, layer);
  }

  remove(key: string, branchId: string | null): Promise<boolean> {
    return this.rows.drop(key, branchId);
  }

  lock(key: string): Promise<void> {
    return this.rows.lock(key);
  }
}
