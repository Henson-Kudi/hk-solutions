import type { AuditLog } from '@hk/core/audit/application';
import type { BillingAudit } from './ports';

/**
 * Sends what happens to a business's subscription, charges and payments
 * into the business's audit log (core/audit).
 *
 * The use cases call it inside the business's unit of work, and the audit
 * log writes in the transaction that is open: the change and its record are
 * saved together or not at all.
 *
 * A price book belongs to no business, so its publication goes in no
 * business's trail: the book itself is kept, at each version, and never
 * changed (ADR 0103).
 */
export const createBillingAudit = (
  log: Pick<AuditLog, 'record'>,
): BillingAudit => ({
  record: async (event) => {
    if (event.scope === null) return;
    await log.record(event.scope, {
      actor:
        event.actorId === null
          ? { type: 'system', id: null }
          : { type: 'user', id: event.actorId },
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId,
      details: event.details,
    });
  },
});
