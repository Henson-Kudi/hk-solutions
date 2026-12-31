import type { AuditLog, RecordAuditInput } from '@hk/core/audit/application';
import type { BillingAudit } from './ports';

/** Records one entry in HK's platform trail (ADR 0120), in the open transaction. */
export type PlatformAuditRecord = (input: RecordAuditInput) => Promise<unknown>;

/**
 * Sends what happens to a business's subscription, charges and payments
 * into the business's audit log (core/audit).
 *
 * The use cases call it inside the business's unit of work, and the audit
 * log writes in the transaction that is open: the change and its record are
 * saved together or not at all.
 *
 * What HK's staff do also goes in the platform trail, in the same
 * transaction (ADR 0125): a move to new prices in both, with the business
 * named in the platform entry, and a price book's publication, which
 * belongs to no business, in the platform trail only. The book itself is
 * kept, at each version, and never changed (ADR 0103).
 */
export const createBillingAudit = (
  log: Pick<AuditLog, 'record'>,
  platform: PlatformAuditRecord,
): BillingAudit => ({
  record: async (event) => {
    const actor =
      event.actorType === 'system' || event.actorId === null
        ? { type: 'system' as const, id: null }
        : { type: event.actorType, id: event.actorId };
    const entry = {
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId,
    };
    if (event.scope !== null) {
      await log.record(event.scope, {
        actor,
        ...entry,
        details: event.details,
      });
    }
    if (actor.type === 'staff') {
      await platform({
        actor,
        ...entry,
        details:
          event.scope === null
            ? event.details
            : {
                ...event.details,
                tenantId: event.scope.tenantId,
                businessId: event.scope.businessId,
              },
      });
    }
  },
});
