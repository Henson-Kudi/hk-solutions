import type { AuditLog } from '@hk/core/audit/application';
import { PLATFORM_AUDIT_SCOPE } from '@hk/core/audit/domain';
import type { PlatformTrail } from './ports';

/**
 * The platform trail over the audit log (ADR 0120): every staff event goes
 * in the one platform chain, with the staff member as its actor, or the
 * system for the first administrator's invitation.
 *
 * Give it an AuditLog over the platform's store. It records inside the
 * caller's transaction, so the event and the change are kept together.
 */
export const auditPlatformTrail = (log: AuditLog): PlatformTrail => ({
  record: async (event) => {
    await log.record(PLATFORM_AUDIT_SCOPE, {
      actor:
        event.actorStaffId === null
          ? { type: 'system', id: null }
          : { type: 'staff', id: event.actorStaffId },
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId,
      details: event.details,
    });
  },
});
