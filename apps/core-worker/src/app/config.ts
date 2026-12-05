import {
  env,
  loadConfig,
  serviceEnv,
  type Environment,
} from '@hk/platform/config';
import { z } from 'zod';

const schema = z.object({
  ...serviceEnv,
  /** Where to connect, as core's own role (hk_core_app), like core itself. */
  DATABASE_URL: env.url(['postgres:', 'postgresql:']),
  /** Where the queues are, that core's events are handed to. */
  REDIS_URL: env.url(['redis:', 'rediss:']),
});

export type WorkerConfig = Readonly<z.output<typeof schema>>;

/** Reads the worker's configuration. Throws a ConfigError that names every bad variable, never a value. */
export const readWorkerConfig = (environment: Environment): WorkerConfig =>
  loadConfig(schema, environment);
