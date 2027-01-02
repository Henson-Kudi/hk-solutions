/** The signed-in addresses that more than one page links to. */
export const businessPath = (businessId: string) => `/b/${businessId}`;
export const setupPath = (businessId: string) => `/b/${businessId}/setup`;
/** A step of setting a business up that comes after its books. */
export const setupStepPath = (
  businessId: string,
  step: 'start' | 'money' | 'starting-money' | 'opening-balances' | 'products',
  startingPoint?: 'new' | 'existing',
) =>
  `${setupPath(businessId)}/${step}${
    startingPoint === undefined ? '' : `?from=${startingPoint}`
  }`;
export const NEW_BUSINESS_PATH = '/new-business';
/** A settings page of a business; without one, the first the person sees. */
export const settingsPath = (businessId: string, page?: string) =>
  `${businessPath(businessId)}/settings${page === undefined ? '' : `/${page}`}`;

/** Where a business opens: its setup while that is unfinished, else Home. */
export const openPath = (business: {
  readonly businessId: string;
  readonly status: 'SETUP' | 'ACTIVE';
  readonly isOwner: boolean;
}) =>
  business.status === 'SETUP' && business.isOwner
    ? setupPath(business.businessId)
    : businessPath(business.businessId);
