import { ACCOUNT_AUDIT_TENANT_ID } from './account-scope';
import type { AuditScope } from './audit-event';

/**
 * The platform trail (ADR 0120): what HK's staff do, in one chain of its
 * own, apart from every business and every account.
 *
 * The chain code is the same one, so the trail is named with the same two
 * fields a business's is, both the nil UUID:
 *
 *   tenantId    ACCOUNT_AUDIT_TENANT_ID, which no tenant can have
 *   businessId  the same, which no account or business can have
 *
 * An account's chain has the nil tenant and a user's id, so the two never
 * meet; and the platform's sorts before every other chain, as compareChains
 * and PostgreSQL both order uuids.
 *
 * Use PLATFORM_AUDIT_SCOPE and isPlatformAuditScope, and never build one by hand.
 */
export const PLATFORM_AUDIT_SCOPE: AuditScope = Object.freeze({
  tenantId: ACCOUNT_AUDIT_TENANT_ID,
  businessId: ACCOUNT_AUDIT_TENANT_ID,
});

/** True when the scope names the platform trail. */
export const isPlatformAuditScope = (scope: AuditScope): boolean =>
  scope.tenantId === PLATFORM_AUDIT_SCOPE.tenantId &&
  scope.businessId === PLATFORM_AUDIT_SCOPE.businessId;
