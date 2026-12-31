import { runWithTenantContext } from '@hk/platform/db';
import type { Principal } from '@hk/platform/internal-auth';
import type { IncomingMessage, ServerResponse } from 'node:http';

/** What this reads of a request: what `internalAuth` found, set before it. */
type VerifiedRequest = IncomingMessage & {
  hkAuth?: { status: string; principal?: Principal };
};

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * The routes on one business that run in its transaction. Not `price-moves`:
 * billing reads the price book and HK's policy in system transactions
 * before it opens the business's, so that route keeps its own transactions
 * (`@Idempotent({ transactions: 'own' })`), which is safe because a move
 * made again changes nothing (Henson, 2026-12-31).
 */
const ENTERED = ['claims', 'grants'] as const;

/** `/staff/tenants/<uuid>/businesses/<uuid>/<entered>`, then the end, `/` or `?`. */
const ON_A_BUSINESS = new RegExp(
  `^/staff/tenants/(${UUID})/businesses/(${UUID})/(?:${ENTERED.join('|')})(?:[/?]|$)`,
  'i',
);

/**
 * A member of HK's staff working on one business (ADR 0124): from here on
 * the request runs in that business's tenant context, so the idempotency
 * layer opens the business's own transaction, the use case joins it, and
 * the change, its Idempotency-Key and both audit entries are saved together
 * or not at all (ADR 0125). Row-level security then shows that business's
 * rows only.
 *
 * Only for a staff token, which `internalAuth` has verified before this
 * runs, and only for the route shape above, with both ids well formed. Any
 * other request goes on as it came: a route's own pipes refuse a bad id.
 * Which staff may do what stays the routes' and the use cases' to say:
 * entering the business gives no permission.
 */
export const staffBusinessContext =
  () =>
  (
    request: VerifiedRequest,
    _response: ServerResponse,
    next: () => void,
  ): void => {
    const auth = request.hkAuth;
    const match = ON_A_BUSINESS.exec(request.url ?? '');
    if (
      auth?.status !== 'authenticated' ||
      auth.principal?.kind !== 'staff' ||
      !match
    ) {
      next();
      return;
    }
    const [, tenantId, businessId] = match as unknown as [
      string,
      string,
      string,
    ];
    runWithTenantContext(
      {
        tenantId: tenantId.toLowerCase(),
        businessId: businessId.toLowerCase(),
      },
      () => next(),
    );
  };
