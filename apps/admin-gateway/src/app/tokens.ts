/** The table of the admin gateway's routes. */
export const ROUTES = Symbol('hk.admin-gateway.routes');

/** Asks core whose staff session a token is. */
export const STAFF_SESSIONS = Symbol('hk.admin-gateway.staff-sessions');

/** Signs the token core is given with a request. */
export const SIGNER = Symbol('hk.admin-gateway.signer');

/** Where core is. */
export const CORE_URL = Symbol('hk.admin-gateway.core-url');

/** How often anyone may ask. */
export const LIMITS = Symbol('hk.admin-gateway.limits');

/** The networks requests are taken from. */
export const NETWORKS = Symbol('hk.admin-gateway.networks');

/** How many proxies of ours stand in front of the admin gateway. */
export const TRUSTED_PROXY_HOPS = Symbol('hk.admin-gateway.trusted-proxy-hops');

/** Closes what the admin gateway holds open, when it stops. */
export const SHUTDOWN = Symbol('hk.admin-gateway.shutdown');

/** Sends a request on to core. */
export const FORWARDER = Symbol('hk.admin-gateway.forwarder');
