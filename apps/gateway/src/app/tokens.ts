/** The table of which public URL goes to which service. */
export const ROUTES = Symbol('hk.gateway.routes');

/** Asks core whether a request may go through. */
export const ADMISSIONS = Symbol('hk.gateway.admissions');

/** Signs the token a service is given with a request. */
export const SIGNER = Symbol('hk.gateway.signer');

/** Where each service is, by its name. */
export const SERVICE_URLS = Symbol('hk.gateway.service-urls');

/** Sends a request on to a service. */
export const FORWARDER = Symbol('hk.gateway.forwarder');
