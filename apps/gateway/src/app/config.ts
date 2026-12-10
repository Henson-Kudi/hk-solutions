import {
  env,
  loadConfig,
  serviceEnv,
  type Environment,
} from '@hk/platform/config';
import { z } from 'zod';

const httpUrl = z.string().refine((value) => {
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
 * Where each service is, by its name: `{"core":"http://core:3000"}`. A
 * service that is not listed is not deployed here.
 */
const serviceUrls = (): z.ZodType<Record<string, string>, string> =>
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
      z
        .record(
          z.string().regex(/^[a-z][a-z0-9-]*$/, 'is not the name of a service'),
          httpUrl,
          'must be an object of service names, each with its URL',
        )
        .refine((urls) => 'core' in urls, 'must say where core is'),
    ) as unknown as z.ZodType<Record<string, string>, string>;

/**
 * The gateway's own signing key, a private JWK as JSON: P-256, with its id.
 * A secret, from the secret store. Whether it is a key the gateway can sign
 * with is checked where the signer is made.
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

const schema = z.object({
  ...serviceEnv,
  /** Where each service is. Core must be among them: nothing works without it. */
  HK_SERVICE_URLS: serviceUrls(),
  /** How long core may take to say it is ready before the gateway counts it as not. */
  CORE_HEALTH_TIMEOUT: env.duration().default(1_500),
  /** The key the gateway signs with. The services hold its public half. */
  INTERNAL_AUTH_SIGNING_KEY: signingKey(),
  /** Where rate limits are counted, so that every gateway shares the count. */
  REDIS_URL: env.url(['redis:', 'rediss:']),
  /**
   * How many proxies of ours stand in front of the gateway: 0 when it is
   * reached directly, 1 behind one load balancer. It has no default: with
   * the wrong number, everybody is counted as one address, or anybody can
   * pick the address they are counted under.
   */
  TRUSTED_PROXY_HOPS: env.integer({ min: 0, max: 5 }),
  /** Requests a minute from one address. Many people can share one. */
  RATE_LIMIT_ADDRESS_PER_MINUTE: env
    .integer({ min: 1, max: 100_000 })
    .default(600),
  /**
   * Requests a minute from one address to the routes that need no session:
   * signing up, signing in (ADR 0079). Counted as well as the limit above.
   */
  RATE_LIMIT_PUBLIC_ADDRESS_PER_MINUTE: env
    .integer({ min: 1, max: 100_000 })
    .default(20),
  /** Requests a minute for one signed-in person. */
  RATE_LIMIT_PERSON_PER_MINUTE: env
    .integer({ min: 1, max: 100_000 })
    .default(300),
  /** How long core may take to say whether a request may go through. */
  ADMISSION_TIMEOUT: env.duration().default(3_000),
  /** How long a service may stay silent before the client is told 504. */
  UPSTREAM_TIMEOUT: env.duration().default(30_000),
});

export type GatewayConfig = Readonly<z.output<typeof schema>>;

/** Reads the gateway's configuration. Throws a ConfigError that names every bad variable, never a value. */
export const readGatewayConfig = (environment: Environment): GatewayConfig =>
  loadConfig(schema, environment);
