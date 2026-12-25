/**
 * Which public URL goes where, for a gateway (ADR 0069, ADR 0121).
 *
 * A public URL is `/v1`, then a prefix, then the rest:
 *
 *   /v1/sales/invoices/42  ->  the route of "/sales", asked for /sales/invoices/42
 *
 * The version is the gateway's. A service never sees it. What a route is,
 * beyond its prefix, is the gateway's to say.
 */

/** Every public URL starts with this. Phones in the field keep calling it for years. */
export const API_PREFIX = '/v1';

export interface PrefixMatch<R> {
  route: R;
  /** The path the service is asked for: the public one without the version. */
  upstreamPath: string;
}

export interface PrefixTable<R> {
  /** The routes, longest prefix first. */
  readonly routes: readonly R[];
  /**
   * The route of a request's path (without its query), or undefined when no
   * route owns it. A path the gateway will not read the same way as the
   * service behind it would is no route either.
   */
  match(path: string): PrefixMatch<R> | undefined;
}

const PREFIX = /^\/[a-z0-9-]+(\/[a-z0-9-]+)*$/;

/**
 * Anything in a path that two programs could read differently: a segment
 * that climbs ("..") or stands still ("."), an empty segment ("//"), a
 * backslash, or a percent-encoded slash, backslash or dot.
 */
const AMBIGUOUS = /(^|\/)\.{1,2}(\/|$)|\/\/|\\|%2f|%5c|%2e/i;

/**
 * Throws when a prefix is not of the form /path, or two routes claim the
 * same one. The longest prefix wins, by whole segments.
 */
export const createPrefixTable = <R extends { prefix: string }>(
  routes: readonly R[],
): PrefixTable<R> => {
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
