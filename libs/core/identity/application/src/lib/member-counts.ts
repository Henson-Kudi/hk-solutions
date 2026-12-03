import type {
  AccessUnitOfWork,
  BusinessScope,
  MembershipRepository,
} from './ports';

/**
 * How many people use a business, as billing counts them (ADR 0060).
 *
 * core/billing charges for each user beyond what a plan includes, and asks
 * through its `UsageReader` port. This is identity's answer, with the
 * port's shape; it is given to billing where the server is put together.
 *
 * A user is a person who can enter the business now: an active member,
 * its owner included. A suspended or removed member is not counted, and
 * neither is an invitation nobody has accepted.
 */
export interface MemberCountsOptions {
  memberships: Pick<MembershipRepository, 'list'>;
  unitOfWork: Pick<AccessUnitOfWork, 'tenant'>;
}

export const createMemberCounts = (
  options: MemberCountsOptions,
): { counts(scope: BusinessScope): Promise<{ users: number }> } => ({
  // Billing asks outside any unit of work; asked inside one, this joins it.
  counts: (scope) =>
    options.unitOfWork.tenant(scope, async () => ({
      users: (await options.memberships.list()).filter(
        (membership) => membership.status === 'active',
      ).length,
    })),
});
