/** The table of which public URL goes to which service. */
export const ROUTES = Symbol('hk.gateway.routes');

/** Asks core whether a request may go through. */
export const ADMISSIONS = Symbol('hk.gateway.admissions');

/** Signs the token a service is given with a request. */
export const SIGNER = Symbol('hk.gateway.signer');

/** Where each service is, by its name. */
export const SERVICE_URLS = Symbol('hk.gateway.service-urls');

/** How often anyone may ask. */
export const LIMITS = Symbol('hk.gateway.limits');

/** How many proxies of ours stand in front of the gateway. */
export const TRUSTED_PROXY_HOPS = Symbol('hk.gateway.trusted-proxy-hops');

/** Closes what the gateway holds open, when it stops. */
export const SHUTDOWN = Symbol('hk.gateway.shutdown');

/** Sends a request on to a service. */
export const FORWARDER = Symbol('hk.gateway.forwarder');
