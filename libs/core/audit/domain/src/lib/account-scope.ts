import { isUuid } from '@hk/platform/universal';
import type { AuditScope } from './audit-event';

/**
 * The audit trail of an account.
 *
 * Some things happen to a person's account before any business is chosen:
 * signing in, changing a password, adding a passkey. They belong to no
 * business's chain. Each account has a chain of its own instead, kept apart
 * from the businesses' (see ADR 0023).
 *
 * The chain code is the same one, so an account's chain is named with the
 * same two fields a business's is:
 *
 *   tenantId    always ACCOUNT_AUDIT_TENANT_ID, which no tenant can have
 *   businessId  the account's (the user's) id
 *
 * Use accountAuditScope and accountOf, and never build or read one by hand.
 */

/**
 * The "tenant" every account chain is filed under: the nil UUID. Ids here
 * are UUID version 7, so no tenant, business or user can ever be given it.
 */
export const ACCOUNT_AUDIT_TENANT_ID = '00000000-0000-0000-0000-000000000000';

/** The chain of one account. */
export const accountAuditScope = (userId: string): AuditScope => ({
  tenantId: ACCOUNT_AUDIT_TENANT_ID,
  businessId: userId,
});

/** True when the scope names an account's chain, not a business's. */
export const isAccountAuditScope = (scope: AuditScope): boolean =>
  scope.tenantId === ACCOUNT_AUDIT_TENANT_ID &&
  isUuid(scope.businessId) &&
  scope.businessId !== ACCOUNT_AUDIT_TENANT_ID;

/** The account a scope is the chain of, or null when it is a business's chain. */
export const accountOf = (scope: AuditScope): string | null =>
  isAccountAuditScope(scope) ? scope.businessId : null;
