import {
  env,
  loadConfig,
  serviceEnv,
  type Environment,
} from '@hk/platform/config';
import { createNetworkAllowlist } from '@hk/platform/edge';
import { z } from 'zod';

/** Where core is: http or https, with no user or password in it. */
const coreUrl = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.username === '' &&
      url.password === ''
    );
  } catch {
    return false;
  }
}, 'must be an http or https URL, with no user or password in it');

/**
 * The admin gateway's own signing key, a private JWK as JSON: P-256, with
 * its id. A secret, from the secret store. It is not the merchant
 * gateway's: core trusts each under its own name (ADR 0121).
 */
const signingKey = (): z.ZodType<Record<string, unknown>, string> =>
  z
    .string()
    .transform((text, context): unknown => {
      try {
        return JSON.parse(text);
      } catch {
        context.addIssue({ code: 'custom', message: 'must be JSON' });
        return z.NEVER;
      }
    })
    .pipe(
      z.looseObject(
        {
          kty: z.literal('EC'),
          crv: z.literal('P-256'),
          kid: z.string().min(1),
          d: z.string().min(1),
          x: z.string().min(1),
          y: z.string().min(1),
        },
        'must be a private P-256 key as a JWK, with a kid',
      ),
    ) as unknown as z.ZodType<Record<string, unknown>, string>;

/**
 * The networks requests are taken from, separated by commas:
 * "203.0.113.0/24,2001:db8::/32". Empty or unset, every address. Each entry
 * must be a network: a mistake in one is refused at start, never read as
 * "everyone".
 */
const networks = (): z.ZodType<string[], string | undefined> =>
  z
    .string()
    .optional()
    .transform((text, context) => {
      const entries = (text ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry !== '');
      try {
        createNetworkAllowlist(entries);
      } catch {
        context.addIssue({
          code: 'custom',
          message:
            'must be networks such as 203.0.113.0/24, separated by commas',
        });
        return z.NEVER;
      }
      return entries;
    }) as unknown as z.ZodType<string[], string | undefined>;

const schema = z.object({
  ...serviceEnv,
  /** Where core is. The admin gateway sends to nothing else. */
  CORE_URL: coreUrl,
  /** How long core may take to say it is ready before it counts as not. */
  CORE_HEALTH_TIMEOUT: env.duration().default(1_500),
  /** The key the admin gateway signs with. Core holds its public half. */
  INTERNAL_AUTH_SIGNING_KEY: signingKey(),
  /** Where rate limits are counted, so that every admin gateway shares the count. */
  REDIS_URL: env.url(['redis:', 'rediss:']),
  /**
   * How many proxies of ours stand in front: 0 when it is reached directly,
   * 1 behind one load balancer. No default, as at the merchant gateway.
   */
  TRUSTED_PROXY_HOPS: env.integer({ min: 0, max: 5 }),
  /** The networks requests are taken from (ADR 0121). Unset, every address. */
  ADMIN_ALLOWED_NETWORKS: networks(),
  /** Requests a minute from one address. */
  RATE_LIMIT_ADDRESS_PER_MINUTE: env
    .integer({ min: 1, max: 100_000 })
    .default(120),
  /** Requests a minute from one address to signing in and joining. */
  RATE_LIMIT_PUBLIC_ADDRESS_PER_MINUTE: env
    .integer({ min: 1, max: 100_000 })
    .default(10),
  /** Requests a minute for one member of staff signed in. */
  RATE_LIMIT_STAFF_PER_MINUTE: env
    .integer({ min: 1, max: 100_000 })
    .default(300),
  /** How long core may take to say whose staff session a token is. */
  ADMISSION_TIMEOUT: env.duration().default(3_000),
  /** How long core may stay silent before the client is told 504. */
  UPSTREAM_TIMEOUT: env.duration().default(30_000),
});

export type AdminGatewayConfig = Readonly<z.output<typeof schema>>;

/** Reads the configuration. Throws a ConfigError that names every bad variable, never a value. */
export const readAdminGatewayConfig = (
  environment: Environment,
): AdminGatewayConfig => loadConfig(schema, environment);
