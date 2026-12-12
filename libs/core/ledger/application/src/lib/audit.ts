import type { AuditLog } from '@hk/core/audit/application';
import type { LedgerAudit } from './ports';

/**
 * Sends what people do to the books into the business's audit log
 * (core/audit).
 *
 * The use cases call it inside the business's unit of work, and the audit
 * log writes in the transaction that is open: the journal or the period and
 * its record are saved together or not at all.
 */
export const createLedgerAudit = (
  log: Pick<AuditLog, 'record'>,
): LedgerAudit => ({
  record: async (scope, event) => {
    await log.record(scope, {
      actor: { type: 'user', id: event.actorUserId },
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId,
      details: event.details,
    });
  },
});
