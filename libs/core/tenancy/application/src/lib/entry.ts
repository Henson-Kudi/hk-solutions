import {
  TENANCY_ERRORS,
  mayEnterBusiness,
  type Business,
} from '@hk/core/tenancy/domain';
import { DomainError, type DomainErrorKind } from '@hk/platform/universal';
import type { BusinessRepository } from './ports';

/**
 * Who is acting, and the one gate every use case inside a business goes
 * through. Shared by the business use cases and the branch and warehouse
 * use cases, so the set-up lock is applied in one place.
 */

/**
 * Who is acting, as the gateway established it: core/identity's `authorize`
 * says whether the person is the owner, what they may do and which branches
 * they are limited to, and the gateway passes that on. Tenancy trusts it
 * and does not look it up again.
 */
export interface Actor {
  userId: string;
  isOwner: boolean;
  permissions: readonly string[];
  /**
   * The branches the person's membership limits them to. Null or left out
   * means every branch.
   */
  branchIds?: readonly string[] | null;
}

export const failure = (
  code: string,
  message: string,
  kind: DomainErrorKind,
  details?: Record<string, string | number | boolean | null>,
): DomainError => new DomainError(code, message, { kind, details });

export const denied = (): DomainError =>
  failure(
    TENANCY_ERRORS.ACCESS_DENIED,
    'You do not have access to do this.',
    'forbidden',
  );

export const businessNotFound = (): DomainError =>
  failure(
    TENANCY_ERRORS.BUSINESS_NOT_FOUND,
    'The business was not found.',
    'not-found',
  );

/**
 * The business, for someone who may be in it now: while it is being set
 * up, its owner only. Runs inside the business's unit of work.
 */
export const enterBusiness = async (
  businesses: BusinessRepository,
  actor: Actor,
): Promise<Business> => {
  const business = await businesses.find();
  if (!business) throw businessNotFound();
  if (!mayEnterBusiness(business, actor)) {
    throw failure(
      TENANCY_ERRORS.BUSINESS_IN_SETUP,
      'This business is still being set up. Only its owner can open it for now.',
      'forbidden',
    );
  }
  return business;
};
