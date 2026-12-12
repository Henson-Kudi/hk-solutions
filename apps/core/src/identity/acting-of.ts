import type { Acting } from '@hk/core/identity/application';
import type { UserPrincipal } from '@hk/platform/internal-auth';

/** The member acting, in the business the gateway admitted them to. */
export const actingOf = (user: UserPrincipal): Acting => ({
  scope: { tenantId: user.tenantId, businessId: user.businessId },
  actorUserId: user.userId,
});
