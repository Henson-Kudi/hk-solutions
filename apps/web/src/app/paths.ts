/** The signed-in addresses that more than one page links to. */
export const businessPath = (businessId: string) => `/b/${businessId}`;
export const setupPath = (businessId: string) => `/b/${businessId}/setup`;
export const NEW_BUSINESS_PATH = '/new-business';

/** Where a business opens: its setup while that is unfinished, else Home. */
export const openPath = (business: {
  readonly businessId: string;
  readonly status: 'SETUP' | 'ACTIVE';
  readonly isOwner: boolean;
}) =>
  business.status === 'SETUP' && business.isOwner
    ? setupPath(business.businessId)
    : businessPath(business.businessId);
