import type { Core } from '@hk/core/assembly';
import type { UserPrincipal } from '@hk/platform/internal-auth';

/** Who is acting in a business, as tenancy, billing and the ledger ask. */
export interface InBusiness {
  scope: { tenantId: string; businessId: string };
  actor: {
    userId: string;
    isOwner: boolean;
    permissions: readonly string[];
    branchIds: readonly string[] | null;
  };
}

/**
 * The member a user token names, as their membership stands now (ADR 0098).
 * The token says what they may do, not whether they are the owner nor which
 * branches they work in, so identity is asked. Someone who stopped being a
 * member since the token was made is refused here.
 *
 * A route that needs a permission still declares it, and is checked from
 * the token first.
 */
export const inBusiness = async (
  core: Pick<Core, 'access'>,
  user: UserPrincipal,
): Promise<InBusiness> => {
  const access = await core.access.authorize({
    userId: user.userId,
    businessId: user.businessId,
  });
  return {
    scope: { tenantId: access.tenantId, businessId: access.businessId },
    actor: {
      userId: access.userId,
      isOwner: access.isOwner,
      permissions: access.permissions,
      branchIds: access.branchIds,
    },
  };
};
