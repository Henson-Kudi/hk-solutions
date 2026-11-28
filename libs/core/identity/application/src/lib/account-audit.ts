import type { AuditLog } from '@hk/core/audit/application';
import { accountAuditScope } from '@hk/core/audit/domain';
import type { AccountAudit } from './ports';

/**
 * Sends what happens to an account into that account's audit trail
 * (core/audit, ADR 0023).
 *
 * `log` must be an audit log over the ACCOUNT store, not the business one:
 * on the server, `createAuditLog({ store: new PgAccountAuditStore(...) })`.
 * Each store refuses the other's scopes, so a mix-up fails loudly instead
 * of filing a sign-in under a business.
 *
 * The identity use cases call it inside their unit of work, and the audit
 * log writes in the transaction that is open. So a sign-in and its record
 * are saved together or not at all.
 */
export const createAccountAudit = (
  log: Pick<AuditLog, 'record'>,
): AccountAudit => ({
  record: async (userId, event) => {
    await log.record(accountAuditScope(userId), {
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
