import {
  CORE_PUBLIC_ROUTES,
  CORE_SERVICE,
  type CorePublicRoute,
  type RouteKind,
  type RouteProduct,
} from '@hk/contracts/core-api';
import {
  PRODUCT_KEYS,
  type ProductManifest,
} from '@hk/contracts/product-manifest';

/**
 * Which public URL goes to which service (plan section 13.1, ADR 0069).
 *
 * A public URL is `/v1`, then a prefix a service owns, then the rest:
 *
 *   /v1/sales/invoices/42  ->  the sales service, as /sales/invoices/42
 *
 * The version is the gateway's. A service never sees it.
 */

/** Every public URL starts with this. Phones in the field keep calling it for years. */
export const API_PREFIX = '/v1';

export interface Route {
  /** What the service owns, as its manifest says it: "/sales". */
  prefix: string;
  /** The service the request is forwarded to: "sales", or "core". */
  service: string;
  /** The product a business must have to use it: asked of core before forwarding. */
  product: RouteProduct;
  /**
   * What the route needs of whoever calls it (ADR 0079): no session, a
   * session, or a session and a business. Every route of a product needs a
   * business.
   */
  kind: RouteKind;
}

export interface RouteMatch {
  route: Route;
  /** The path the service is asked for: the public one without the version. */
  upstreamPath: string;
}

export interface RouteTable {
  readonly routes: readonly Route[];
  /**
   * The route of a request's path (without its query), or undefined when no
   * service owns it. A path the gateway will not read the same way as the
   * service behind it would is no route either.
   */
  match(path: string): RouteMatch | undefined;
}

const PREFIX = /^\/[a-z0-9-]+(\/[a-z0-9-]+)*$/;

/**
 * The prefix of a product that has no manifest yet: its key, as a URL
 * writes it. A key may have an underscore ("multi_business"); a prefix may
 * not, so it becomes a dash.
 */
export const defaultPrefix = (key: string): string =>
  `/${key.replaceAll('_', '-')}`;

/**
 * The routes of the products. A product with a manifest has the prefixes
 * its manifest declares. A product without one yet is still known by its
 * key (`/sales`), so that a business without the product is told so (402)
 * and not that the address does not exist.
 */
export const productRoutes = (
  manifests: readonly ProductManifest[] = [],
): Route[] =>
  PRODUCT_KEYS.flatMap((key) => {
    const manifest = manifests.find((each) => each.key === key);
    const prefixes = manifest ? manifest.publicRoutes : [defaultPrefix(key)];
    return prefixes.map((prefix): Route => ({
      prefix,
      service: key,
      product: key,
      kind: 'business',
    }));
  });

/**
 * Core's own public routes, each with what it needs (ADR 0079). A
 * `business` one any business may use, whatever products it has.
 */
export const coreRoutes = (
  routes: readonly CorePublicRoute[] = CORE_PUBLIC_ROUTES,
): Route[] =>
  routes.map(({ prefix, kind }) => ({
    prefix,
    service: CORE_SERVICE,
    product: 'core',
    kind,
  }));

/**
 * Anything in a path that two programs could read differently: a segment
 * that climbs ("..") or stands still ("."), an empty segment ("//"), a
 * backslash, or a percent-encoded slash, backslash or dot.
 */
const AMBIGUOUS = /(^|\/)\.{1,2}(\/|$)|\/\/|\\|%2f|%5c|%2e/i;

export const createRouteTable = (routes: readonly Route[]): RouteTable => {
  const seen = new Set<string>();
  for (const { prefix } of routes) {
    if (!PREFIX.test(prefix)) {
      throw new Error(`Route prefix "${prefix}" is not of the form /path.`);
    }
    if (seen.has(prefix)) {
      throw new Error(`Two routes claim the prefix "${prefix}".`);
    }
    seen.add(prefix);
  }
  // Longest first: "/sales/reports" before "/sales".
  const ordered = [...routes].sort((a, b) => b.prefix.length - a.prefix.length);

  return {
    routes: ordered,
    match: (path) => {
      // The slash is said for the reader: without it nothing would match
      // anyway, since what is left would not start with a prefix's slash.
      if (!path.startsWith(`${API_PREFIX}/`) || AMBIGUOUS.test(path)) {
        return undefined;
      }
      const upstreamPath = path.slice(API_PREFIX.length);
      const route = ordered.find(
        ({ prefix }) =>
          upstreamPath === prefix || upstreamPath.startsWith(`${prefix}/`),
      );
      return route ? { route, upstreamPath } : undefined;
    },
  };
};
