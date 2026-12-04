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

const schema = z.object({
  ...serviceEnv,
  /** Where each service is. Core must be among them: nothing works without it. */
  HK_SERVICE_URLS: serviceUrls(),
  /** How long core may take to say it is ready before the gateway counts it as not. */
  CORE_HEALTH_TIMEOUT: env.duration().default(1_500),
});

export type GatewayConfig = Readonly<z.output<typeof schema>>;

/** Reads the gateway's configuration. Throws a ConfigError that names every bad variable, never a value. */
export const readGatewayConfig = (environment: Environment): GatewayConfig =>
  loadConfig(schema, environment);
