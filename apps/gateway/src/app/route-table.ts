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
import {
  API_PREFIX,
  createPrefixTable,
  type PrefixMatch,
  type PrefixTable,
} from '@hk/platform/edge';

/**
 * Which public URL goes to which service (plan section 13.1, ADR 0069).
 *
 * A public URL is `/v1`, then a prefix a service owns, then the rest:
 *
 *   /v1/sales/invoices/42  ->  the sales service, as /sales/invoices/42
 *
 * The version is the gateway's. A service never sees it.
 */

export { API_PREFIX };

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

/** A route the path matched, and what the service is asked for. */
export type RouteMatch = PrefixMatch<Route>;

/**
 * Which route a path is (ADR 0069): the longest prefix, by whole segments.
 * A path the gateway will not read the same way as the service behind it
 * would is no route (`@hk/platform/edge`).
 */
export type RouteTable = PrefixTable<Route>;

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

export const createRouteTable = (routes: readonly Route[]): RouteTable =>
  createPrefixTable(routes);
