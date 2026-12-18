import {
  addressPrefill,
  businessDetailsSetting,
  type Business,
  type BusinessDetails,
  type ResolvedSetting,
  type SettingDefinition,
} from '@hk/core/tenancy/domain';
import type { Address } from '@hk/country-packs/kernel';
import type { Actor } from './entry';
import type { BusinessPacks, BusinessScope } from './ports';
import type { SettingsService } from './settings';

/**
 * How to reach a business and its branches, and where to find them (ADR
 * 0114, ADR 0115): the details setting, read and changed through settings.
 *
 * Reading runs offline: a till prints its branch's address and phone on a
 * receipt with no connection. Changing needs the server.
 */
export const DETAILS_USE_CASES = {
  viewDetails: { name: 'core.tenancy.view_details', offline: true },
  changeBusinessDetails: {
    name: 'core.tenancy.change_business_details',
    offline: false,
  },
  changeBranchDetails: {
    name: 'core.tenancy.change_branch_details',
    offline: false,
  },
} as const;

export interface DetailsView extends ResolvedSetting<BusinessDetails> {
  /**
   * When no address applies yet, the one a screen starts from, taken from
   * the legal details (the UAE's emirate). A suggestion: nothing is stored
   * until someone saves it. Null otherwise.
   */
  addressPrefill: Address | null;
}

export interface DetailsService {
  /** The business's details, or a branch's when `branchId` is given. */
  viewDetails(input: {
    scope: BusinessScope;
    actor: Actor;
    branchId?: string | null;
  }): Promise<DetailsView>;
  /**
   * Changes the business's details. A field given null is cleared. Needs
   * `business:update`.
   */
  changeBusinessDetails(input: {
    scope: BusinessScope;
    actor: Actor;
    changes: unknown;
  }): Promise<DetailsView>;
  /**
   * Changes what a branch has for itself: its address, phone and hours. A
   * field given null goes back to the business's. Needs `business:update`.
   */
  changeBranchDetails(input: {
    scope: BusinessScope;
    actor: Actor;
    branchId: string;
    changes: unknown;
  }): Promise<DetailsView>;
}

export const createDetails = (options: {
  settings: SettingsService;
  packs: BusinessPacks;
}): DetailsService => {
  const { settings, packs } = options;

  /**
   * The definition for the business's country, and what its legal details
   * suggest for the address. Settings calls it inside the business's unit
   * of work, so the business is the one just let in.
   */
  const forBusiness = () => {
    let prefill: Address | null = null;
    const definition = (
      business: Business,
    ): SettingDefinition<BusinessDetails> => {
      const pack = packs.find(business.country);
      // A business is only ever made in a country that is served.
      if (!pack.ok) throw pack.error;
      prefill = addressPrefill(pack.value.address, business.registration);
      return businessDetailsSetting({
        addressFormat: pack.value.address,
        phoneRegion: business.country,
      });
    };
    const view = (resolved: ResolvedSetting<BusinessDetails>): DetailsView => ({
      ...resolved,
      addressPrefill: resolved.values.address === null ? prefill : null,
    });
    return { definition, view };
  };

  return {
    viewDetails: async (input) => {
      const { definition, view } = forBusiness();
      return view(
        await settings.readSetting({
          scope: input.scope,
          actor: input.actor,
          definition,
          branchId: input.branchId ?? null,
        }),
      );
    },
    changeBusinessDetails: async (input) => {
      const { definition, view } = forBusiness();
      return view(
        await settings.changeBusinessSetting({
          scope: input.scope,
          actor: input.actor,
          definition,
          changes: input.changes,
        }),
      );
    },
    changeBranchDetails: async (input) => {
      const { definition, view } = forBusiness();
      return view(
        await settings.changeBranchSetting({
          scope: input.scope,
          actor: input.actor,
          definition,
          branchId: input.branchId,
          changes: input.changes,
        }),
      );
    },
  };
};
