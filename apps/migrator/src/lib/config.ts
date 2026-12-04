import { parseArgs } from 'node:util';
import {
  ConfigError,
  env,
  loadConfig,
  serviceEnv,
  type Environment,
} from '@hk/platform/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: serviceEnv.NODE_ENV,
  LOG_LEVEL: serviceEnv.LOG_LEVEL,
  /**
   * Where to connect, as the migrator's own role (hk_migrator), never as a
   * service's role: postgres://hk_migrator:<password>@host:5432/database.
   */
  DATABASE_URL: env.url(['postgres:', 'postgresql:']),
  /** The services to migrate, for example "core,sales". */
  HK_SERVICES: env
    .list()
    .refine((names) => names.length > 0, 'must name at least one service'),
});

export type MigratorConfig = Readonly<z.output<typeof schema>>;

/**
 * Reads the migrator's configuration from the environment.
 *
 * `--services core,sales` on the command line replaces HK_SERVICES, for a
 * run by hand. Nothing else is taken from the command line, and above all
 * not the database URL: arguments show in the process list.
 */
export const readMigratorConfig = (
  environment: Environment,
  args: readonly string[],
): MigratorConfig => {
  let services: string | undefined;
  try {
    services = parseArgs({
      args: [...args],
      options: { services: { type: 'string' } },
      strict: true,
    }).values.services;
  } catch {
    // Node's own message repeats the argument, which may be a secret that
    // was passed by mistake.
    throw new ConfigError([
      {
        key: 'arguments',
        message: 'only --services <names> is understood',
      },
    ]);
  }
  return loadConfig(
    schema,
    services === undefined
      ? environment
      : { ...environment, HK_SERVICES: services },
  );
};
