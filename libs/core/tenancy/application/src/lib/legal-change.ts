import {
  parseBusinessIdentity,
  type BusinessIdentityInput,
} from '@hk/core/tenancy/domain';
import type { LocalizedText } from '@hk/platform/universal';
import type {
  BusinessPacks,
  BusinessRepository,
  BusinessScope,
  TenancyUnitOfWork,
} from './ports';

/** What a change to a business's legal details will do. */
export interface LegalChange {
  /** The name it trades under. */
  businessName: string;
  /** The new legal name, null when it is taken away; absent when kept. */
  legalName?: string | null;
  /** The new legal form; absent when kept. */
  legalForm?: LocalizedText;
  /** Which registration details change. Their names, never their values. */
  registration: readonly LocalizedText[];
}

export interface LegalChangePreviewOptions {
  businesses: BusinessRepository;
  unitOfWork: TenancyUnitOfWork;
  packs: BusinessPacks;
}

/**
 * Says what a change to the legal details will do, for the words a person
 * reads before confirming it (ADR 0099). It changes nothing, checks nobody's
 * access, and is not to be exposed as a route.
 *
 * A change that would be refused is described as changing nothing: the route
 * says why when the action runs. Null when there is no such business.
 */
export const createLegalChangePreview =
  (options: LegalChangePreviewOptions) =>
  (
    scope: BusinessScope,
    changes: Pick<
      BusinessIdentityInput,
      'legalName' | 'legalForm' | 'registration'
    >,
  ): Promise<LegalChange | null> =>
    options.unitOfWork.tenant(scope, async () => {
      const business = await options.businesses.find();
      if (!business) return null;
      const nothing: LegalChange = {
        businessName: business.name,
        registration: [],
      };
      const pack = options.packs.find(business.country);
      if (!pack.ok) return nothing;
      const { legalName, legalForm, registration } = changes;
      const next = parseBusinessIdentity(
        {
          ...business,
          ...(legalName === undefined ? {} : { legalName }),
          ...(legalForm === undefined ? {} : { legalForm }),
          ...(registration === undefined ? {} : { registration }),
        },
        pack.value,
      );
      if (!next.ok) return nothing;

      const { legalForms, registrationFields } = pack.value.business;
      const form =
        next.value.legalForm === business.legalForm
          ? undefined
          : legalForms.find(({ key }) => key === next.value.legalForm)?.name;
      return {
        ...nothing,
        ...(next.value.legalName === business.legalName
          ? {}
          : { legalName: next.value.legalName }),
        ...(form === undefined ? {} : { legalForm: form }),
        registration: registrationFields
          .filter(
            ({ key }) =>
              next.value.registration[key] !== business.registration[key],
          )
          .map(({ label }) => label),
      };
    });
