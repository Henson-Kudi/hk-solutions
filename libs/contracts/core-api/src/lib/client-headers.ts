/**
 * What a client puts on its requests to the gateway (plan section 13.1),
 * named once for the clients and the gateway alike.
 */

/** Every public address starts with it (ADR 0069). */
export const API_PREFIX = '/v1';

/** The business a request is in: required on a route of the `business` kind. */
export const BUSINESS_HEADER = 'x-business-id';

/** The branch a request is for, when it is for one. */
export const BRANCH_HEADER = 'x-branch-id';

/**
 * Every write carries one (ADR 0005): the same key for a request sent again,
 * so it is done once. As @hk/platform/idempotency reads it.
 */
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
