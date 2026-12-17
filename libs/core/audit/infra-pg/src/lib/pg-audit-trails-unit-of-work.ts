import type { AuditTrailsUnitOfWork } from '@hk/core/audit/application';
import {
  runWithTenantContext,
  withSystemTransaction,
  withTenantTransaction,
  type Database,
} from '@hk/platform/db';

/**
 * Reads of the audit trails on PostgreSQL: a business's inside a tenant
 * transaction, where row-level security shows only its rows; a person's
 * own outside any business, where the account trail is kept.
 */
export const createPgAuditTrailsUnitOfWork = (
  database: Database,
): AuditTrailsUnitOfWork => ({
  tenant: (scope, action) =>
    runWithTenantContext(
      { tenantId: scope.tenantId, businessId: scope.businessId },
      () => withTenantTransaction(database, action),
    ),
  system: (action) => withSystemTransaction(database, action),
});
