import type { AuditLog } from '@hk/core/audit/application';
import type { TenancyAudit } from './ports';

/**
 * Sends changes to a business, its branches and its warehouses into the
 * business's audit log (core/audit).
 *
 * The use cases call it inside the business's unit of work, and the audit
 * log writes in the transaction that is open: the change and its record are
 * saved together or not at all.
 */
export const createTenancyAudit = (
  log: Pick<AuditLog, 'record'>,
): TenancyAudit => ({
  record: async (scope, event) => {
    await log.record(scope, {
      actor:
        event.actorUserId === null
          ? { type: 'system', id: null }
          : { type: 'user', id: event.actorUserId },
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId,
      details: event.details,
    });
  },
});
