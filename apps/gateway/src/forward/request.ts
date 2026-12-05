import { AppError, unauthenticated } from '@hk/platform/errors';

/**
 * What a client says about its request, in headers (plan section 13.1):
 *
 *   Authorization: Bearer <access token>   who they are: their session
 *   X-Business-Id: <id>                    the business the request is in
 *   X-Branch-Id: <id>                      the branch, when it is in one
 *
 * Nothing here is believed. It is what core is asked about.
 */
export const BUSINESS_HEADER = 'x-business-id';
export const BRANCH_HEADER = 'x-branch-id';

export const GATEWAY_ERRORS = {
  /** 400. A request to a service must say which business it is in. */
  BUSINESS_REQUIRED: 'GATEWAY_BUSINESS_REQUIRED',
  /** 400. X-Business-Id or X-Branch-Id is not an id. */
  HEADER_INVALID: 'GATEWAY_HEADER_INVALID',
  /** 503. Core could not be asked, or its answer could not be read. */
  CORE_UNAVAILABLE: 'GATEWAY_CORE_UNAVAILABLE',
  /** 503. The service the address belongs to is not deployed here. */
  SERVICE_NOT_DEPLOYED: 'GATEWAY_SERVICE_NOT_DEPLOYED',
  /** 502. The service could not be reached, or broke off. */
  UPSTREAM_UNREACHABLE: 'GATEWAY_UPSTREAM_UNREACHABLE',
  /** 504. The service did not answer in time. */
  UPSTREAM_TIMEOUT: 'GATEWAY_UPSTREAM_TIMEOUT',
} as const;

type Headers = Readonly<Record<string, string | string[] | undefined>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The scheme in any case, as HTTP has it. The token is at most as long as
 * the contract with core allows, and has nothing in it but printable
 * characters: anything else is no session token, and is not sent to core.
 */
const BEARER = /^Bearer ([\x21-\x7e]{1,512})$/i;

/**
 * The access token of the request. Without one the answer is 401, and core
 * is not asked: there is nobody to ask about.
 */
export const accessTokenOf = (headers: Headers): string => {
  const sent = headers['authorization'];
  const token = BEARER.exec(typeof sent === 'string' ? sent : '')?.[1];
  if (token === undefined) {
    throw unauthenticated();
  }
  return token;
};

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
