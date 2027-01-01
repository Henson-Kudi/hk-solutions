import type {
  BranchView,
  EntitlementView,
  HomeFocusKey,
  MyAccess,
  MyBusiness,
} from '@hk/contracts/core-api';
import type { Place } from '../api-client';
import { ApiProblem } from '../errors';
import type { CorePort } from './core-port';

/** A business as the fake knows it: what each of core's answers says. */
export interface FakeBusiness {
  readonly business: MyBusiness;
  readonly access: Omit<MyAccess, 'businessId'>;
  readonly entitlements: readonly EntitlementView[];
  readonly branches: readonly BranchView[];
}

/**
 * Core for the screens' tests and stories, in memory: the businesses it is
 * given, and core's refusal (403 IDENTITY_ACCESS_DENIED) for any other.
 */
export class FakeCore implements CorePort {
  /** The methods called, in order: what a test checks was asked. */
  readonly calls: (keyof CorePort)[] = [];
  private readonly businesses: Map<string, FakeBusiness>;

  constructor(businesses: readonly FakeBusiness[] = []) {
    this.businesses = new Map(
      businesses.map((each) => [each.business.businessId, each]),
    );
  }

  async myBusinesses() {
    this.calls.push('myBusinesses');
    return {
      businesses: [...this.businesses.values()].map((each) => each.business),
    };
  }

  async access(place: Place) {
    this.calls.push('access');
    const found = this.find(place);
    return { businessId: found.business.businessId, ...found.access };
  }

  async entitlements(place: Place) {
    this.calls.push('entitlements');
    return { entitlements: [...this.find(place).entitlements] };
  }

  async branches(place: Place) {
    this.calls.push('branches');
    const found = this.find(place);
    const allowed = found.access.branchIds;
    return {
      branches: found.branches.filter(
        (branch) => allowed === null || allowed.includes(branch.id),
      ),
    };
  }

  async setHomeFocus(place: Place, focus: HomeFocusKey) {
    this.calls.push('setHomeFocus');
    const found = this.find(place);
    this.add({ ...found, access: { ...found.access, homeFocus: focus } });
  }

  /** Adds a business, or replaces the one with its id: as core starts one. */
  add(business: FakeBusiness): void {
    this.businesses.set(business.business.businessId, business);
  }

  /** The business as the fake holds it now, for a test to look at. */
  held(businessId: string): FakeBusiness | undefined {
    return this.businesses.get(businessId);
  }

  private find(place: Place): FakeBusiness {
    const found = this.businesses.get(place.businessId);
    if (found === undefined)
      throw new ApiProblem({ status: 403, code: 'IDENTITY_ACCESS_DENIED' });
    return found;
  }
}
