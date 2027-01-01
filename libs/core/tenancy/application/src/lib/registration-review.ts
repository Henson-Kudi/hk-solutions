import { registrationNumbers } from '@hk/core/tenancy/domain';
import { denied } from './entry';
import type {
  BusinessPacks,
  BusinessRepository,
  BusinessScope,
  RegistrationIndex,
  TenancyUnitOfWork,
} from './ports';

/**
 * ID numbers held by businesses of more than one account, for HK's staff to
 * review (ADR 0141). Numbers are never unique across merchants (ADR 0139):
 * a repeat is a thing to look at, never a refusal, and it is never shown to
 * a merchant.
 *
 * Neither runs offline: both read across businesses, on the server.
 */
export const REGISTRATION_REVIEW_USE_CASES = {
  sharedRegistrations: {
    name: 'core.tenancy.shared_registrations',
    offline: false,
  },
  indexRegistration: {
    name: 'core.tenancy.index_registration',
    offline: false,
  },
} as const;

/** What HK's staff need, in HK's own admin (@hk/contracts/permissions). */
export const REGISTRATION_REVIEW_PERMISSION = 'platform:registrations.review';

/** A member of HK's staff, as their token says. */
export interface ReviewingStaff {
  staffId: string;
  permissions: readonly string[];
}

/** One business holding a shared number, with the name it trades under. */
export interface SharedRegistrationHolder extends BusinessScope {
  /** Null when the business is gone. */
  name: string | null;
}

/** A number found in two accounts or more: which, and who holds it. */
export interface SharedRegistrationLine {
  country: string;
  /** The field's key: "niu". Never its value. */
  field: string;
  businesses: SharedRegistrationHolder[];
}

export interface RegistrationReviewOptions {
  businesses: BusinessRepository;
  index: RegistrationIndex;
  unitOfWork: TenancyUnitOfWork;
  packs: BusinessPacks;
}

export interface RegistrationReviewService {
  /**
   * Every ID number held by businesses of two accounts or more, with each
   * business's name. Needs `platform:registrations.review`. The numbers
   * themselves are never given.
   */
  sharedRegistrations(input: {
    staff: ReviewingStaff;
  }): Promise<SharedRegistrationLine[]>;
  /**
   * Mirrors one business's ID numbers into the index, as saving them does.
   * For the operator's backfill command only (ADR 0141): it checks nobody's
   * access and is not to be exposed as a route. False when there is no such
   * business.
   */
  indexRegistration(scope: BusinessScope): Promise<boolean>;
}

export const createRegistrationReview = (
  options: RegistrationReviewOptions,
): RegistrationReviewService => {
  const { businesses, index, unitOfWork, packs } = options;

  const sharedRegistrations: RegistrationReviewService['sharedRegistrations'] =
    async ({ staff }) => {
      if (!staff.permissions.includes(REGISTRATION_REVIEW_PERMISSION)) {
        throw denied();
      }
      const shared = await unitOfWork.system(() => index.shared());
      // Each name is read inside its own business, behind its own wall.
      const names = new Map<string, string | null>();
      for (const scope of shared.flatMap((line) => line.businesses)) {
        if (names.has(scope.businessId)) continue;
        const business = await unitOfWork.tenant(scope, () =>
          businesses.find(),
        );
        names.set(scope.businessId, business?.name ?? null);
      }
      return shared.map((line) => ({
        country: line.country,
        field: line.field,
        businesses: line.businesses.map((scope) => ({
          tenantId: scope.tenantId,
          businessId: scope.businessId,
          name: names.get(scope.businessId) ?? null,
        })),
      }));
    };

  const indexRegistration: RegistrationReviewService['indexRegistration'] = (
    scope,
  ) =>
    unitOfWork.tenant(scope, async () => {
      const business = await businesses.find();
      if (!business) return false;
      const pack = packs.find(business.country);
      if (!pack.ok) throw pack.error;
      await index.replace({
        country: business.country,
        numbers: registrationNumbers(
          business.registration,
          pack.value.business.registrationFields,
        ),
      });
      return true;
    });

  return { sharedRegistrations, indexRegistration };
};
