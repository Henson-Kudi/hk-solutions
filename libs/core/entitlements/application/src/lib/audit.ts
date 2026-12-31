import type { AuditLog, RecordAuditInput } from '@hk/core/audit/application';
import type { EntitlementsAudit } from './ports';

/** Records one entry in HK's platform trail (ADR 0120), in the open transaction. */
export type EntitlementsPlatformRecord = (
  input: RecordAuditInput,
) => Promise<unknown>;

/**
 * Sends what HK's staff do to what a business may use into the business's
 * audit log (core/audit), and into the platform trail (ADR 0120, ADR 0125).
 *
 * - A grant, or a grant taken back: in the business's trail and the
 *   platform's, with the business named in the platform entry.
 * - HK's policy, which belongs to no business: in the platform trail only.
 * - A trial or a subscription's claims, written for billing or onboarding,
 *   are not recorded again: they follow from billing's own entries, made in
 *   the same transaction (ADR 0103).
 *
 * The use cases call it inside their unit of work, and both logs write in
 * the transaction that is open: the change and its records are saved
 * together or not at all.
 */
export const createEntitlementsAudit = (
  log: Pick<AuditLog, 'record'>,
  platform: EntitlementsPlatformRecord,
): EntitlementsAudit => ({
  record: async (event) => {
    if (event.staffId === null) return;
    const actor = { type: 'staff' as const, id: event.staffId };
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
  },
});
