import {
  CORE_BILLING_ROUTES,
  CORE_BRANCH_ROUTES,
  CORE_BUSINESS_ROUTES,
  CORE_ME_ROUTES,
  branchList,
  businessView,
  entitlementList,
  myAccess,
  myBusinesses,
  type BranchList,
  type BusinessView,
  type HomeFocusKey,
  type EntitlementList,
  type MyAccess,
  type MyBusinesses,
} from '@hk/contracts/core-api';
import type { ApiClient, Place } from '../api-client';

/**
 * What the apps ask of core to find their way: the person's businesses,
 * what they may do in one, what it pays for, and its branches. One port
 * per product (plan section 3); this one grows with the screens that use
 * it. The web answers it over HTTP; desktop and mobile will answer it from
 * their own store.
 *
 * Each method rejects with an ApiProblem when refused, and with an
 * ApiUnreachable when no answer came.
 */
export interface CorePort {
  /** The businesses the person can enter now (ADR 0082). */
  myBusinesses(signal?: AbortSignal): Promise<MyBusinesses>;
  /** The business itself: its currency, time zone and fiscal year. */
  business(place: Place, signal?: AbortSignal): Promise<BusinessView>;
  /** What the person may do in a business, as it stands (ADR 0135). */
  access(place: Place, signal?: AbortSignal): Promise<MyAccess>;
  /** Where each product stands in a business (ADR 0101). */
  entitlements(place: Place, signal?: AbortSignal): Promise<EntitlementList>;
  /** The branches the person may work in (ADR 0100). */
  branches(place: Place, signal?: AbortSignal): Promise<BranchList>;
  /** What the person's Home is arranged around, in this business (ADR 0140). */
  setHomeFocus(place: Place, focus: HomeFocusKey): Promise<void>;
}

/** The port over the gateway, for the web. */
export function httpCore(client: ApiClient): CorePort {
  const get = (path: string, signal?: AbortSignal) => ({
    method: 'GET' as const,
    path,
    signal,
  });
  return {
    myBusinesses: (signal) =>
      client.call(get(CORE_ME_ROUTES.businesses, signal), myBusinesses),
    business: (place, signal) =>
      client.call(get(CORE_BUSINESS_ROUTES.business, signal), businessView, {
        place,
      }),
    access: (place, signal) =>
      client.call(get(CORE_BUSINESS_ROUTES.access, signal), myAccess, {
        place,
      }),
    entitlements: (place, signal) =>
      client.call(
        get(CORE_BILLING_ROUTES.entitlements, signal),
        entitlementList,
        { place },
      ),
    branches: (place, signal) =>
      client.call(get(CORE_BRANCH_ROUTES.branches, signal), branchList, {
        place,
      }),
    setHomeFocus: (place, focus) =>
      client.call(
        {
          method: 'PUT',
          path: CORE_BUSINESS_ROUTES.homeFocus,
          body: { focus },
        },
        undefined,
        { place },
      ),
  };
}
