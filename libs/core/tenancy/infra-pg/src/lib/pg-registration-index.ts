import { createHmac } from 'node:crypto';
import type {
  BusinessScope,
  RegistrationIndex,
  SharedRegistration,
} from '@hk/core/tenancy/application';
import type { RegistrationNumber } from '@hk/core/tenancy/domain';
import {
  requireSystemTransaction,
  requireTenantContext,
  requireTenantTransaction,
} from '@hk/platform/db';
import { DomainError } from '@hk/platform/universal';
import { eq, sql } from 'drizzle-orm';
import type { TenancyTables } from './schema';

/** The least key accepted: 32 bytes, as long as the HMAC-SHA256 it keys. */
export const REGISTRATION_INDEX_KEY_MIN_BYTES = 32;

/**
 * The fingerprint of one ID number: hex HMAC-SHA256, under core's key, of
 * the country, the field and the canonical number, each ended by a NUL so
 * no two different triples run together. Without the key a fingerprint
 * says nothing, and a number cannot be tried against it.
 */
export const registrationFingerprint = (
  key: Uint8Array,
  country: string,
  number: RegistrationNumber,
): string =>
  createHmac('sha256', key)
    .update(`${country}\u0000${number.field}\u0000${number.value}\u0000`)
    .digest('hex');

/**
 * The registration index on PostgreSQL (ADR 0141): the global
 * `registration_fingerprints` table. `replace` writes in the tenant
 * transaction of the business it mirrors, for that business only; `shared`
 * reads in a system transaction.
 */
export class PgRegistrationIndex implements RegistrationIndex {
  private readonly key: Uint8Array;

  constructor(
    private readonly tables: TenancyTables,
    key: Uint8Array,
  ) {
    if (key.byteLength < REGISTRATION_INDEX_KEY_MIN_BYTES) {
      throw new DomainError(
        'REGISTRATION_INDEX_KEY_SHORT',
        'The registration index key is too short.',
        {
          kind: 'invariant',
          details: { minBytes: REGISTRATION_INDEX_KEY_MIN_BYTES },
        },
      );
    }
    this.key = Uint8Array.from(key);
  }

  async replace(input: {
    country: string;
    numbers: readonly RegistrationNumber[];
  }): Promise<void> {
    const { registrationFingerprints: table } = this.tables;
    // The business of this transaction, and no other: there is no way to
    // name another one.
    const transaction = requireTenantTransaction();
    const { tenantId, businessId } = requireTenantContext();
    await transaction.delete(table).where(eq(table.businessId, businessId));
    if (input.numbers.length === 0) return;
    await transaction.insert(table).values(
      input.numbers.map((number) => ({
        businessId,
        tenantId,
        country: input.country,
        field: number.field,
        fingerprint: registrationFingerprint(this.key, input.country, number),
      })),
    );
  }

  async shared(): Promise<SharedRegistration[]> {
    const { registrationFingerprints: table } = this.tables;
    const transaction = requireSystemTransaction();
    const rows = await transaction
      .select({
        country: table.country,
        field: table.field,
        holders: sql<
          BusinessScope[]
        >`json_agg(json_build_object('tenantId', ${table.tenantId}, 'businessId', ${table.businessId}) order by ${table.tenantId}, ${table.businessId})`,
      })
      .from(table)
      .groupBy(table.country, table.field, table.fingerprint)
      .having(sql`count(distinct ${table.tenantId}) > 1`)
      .orderBy(
        table.country,
        table.field,
        sql`min(${table.tenantId}::text || '/' || ${table.businessId}::text)`,
      );
    return rows.map((row) => ({
      country: row.country,
      field: row.field,
      businesses: row.holders.map((holder) => ({
        tenantId: holder.tenantId,
        businessId: holder.businessId,
      })),
    }));
  }
}
