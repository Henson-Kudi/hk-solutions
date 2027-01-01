import { BRANCH_HEADER, BUSINESS_HEADER } from '@hk/contracts/core-api';
import { FORWARDING_ERRORS } from '@hk/platform/edge';
import { AppError } from '@hk/platform/errors';

export { accessTokenOf } from '@hk/platform/edge';

/**
 * What a client says about its request, in headers (plan section 13.1):
 *
 *   Authorization: Bearer <access token>   who they are: their session
 *   X-Business-Id: <id>                    the business the request is in
 *   X-Branch-Id: <id>                      the branch, when it is in one
 *
 * Nothing here is believed. It is what core is asked about.
 */
export { BRANCH_HEADER, BUSINESS_HEADER } from '@hk/contracts/core-api';

export const GATEWAY_ERRORS = {
  /** 400. A request to a service must say which business it is in. */
  BUSINESS_REQUIRED: 'GATEWAY_BUSINESS_REQUIRED',
  /** 400. X-Business-Id or X-Branch-Id is not an id. */
  HEADER_INVALID: 'GATEWAY_HEADER_INVALID',
  /** 503. Core could not be asked, or its answer could not be read. */
  CORE_UNAVAILABLE: 'GATEWAY_CORE_UNAVAILABLE',
  /** 503. The service the address belongs to is not deployed here. */
  SERVICE_NOT_DEPLOYED: 'GATEWAY_SERVICE_NOT_DEPLOYED',
  /** 502 and 504: the service could not be reached, or did not answer in time. */
  ...FORWARDING_ERRORS,
} as const;

type Headers = Readonly<Record<string, string | string[] | undefined>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const idIn = (headers: Headers, name: string): string | undefined => {
  if (headers[name] === undefined) {
    return undefined;
  }
  const value = headers[name];
  // Sent twice, a header arrives as both values in one: not an id either.
  if (typeof value !== 'string' || !UUID.test(value)) {
    // Which header, never what was in it.
    throw new AppError(
      GATEWAY_ERRORS.HEADER_INVALID,
      400,
      'A header that names a business or a branch is not an id.',
      { details: { header: name } },
    );
  }
  return value.toLowerCase();
};

/** The business and the branch the request names. A business is required. */
export const placeOf = (
  headers: Headers,
): { businessId: string; branchId: string | null } => {
  const businessId = idIn(headers, BUSINESS_HEADER);
  if (businessId === undefined) {
    throw new AppError(
      GATEWAY_ERRORS.BUSINESS_REQUIRED,
      400,
      'Say which business the request is in, with the X-Business-Id header.',
    );
  }
  return { businessId, branchId: idIn(headers, BRANCH_HEADER) ?? null };
};

/** Whether the request changes something: what core is asked the product for. */
export const modeOf = (method: string | undefined): 'read' | 'write' =>
  ['GET', 'HEAD', 'OPTIONS'].includes((method ?? '').toUpperCase())
    ? 'read'
    : 'write';
