import {
  env,
  loadConfig,
  serviceEnv,
  type Environment,
} from '@hk/platform/config';
import { z } from 'zod';

const schema = z
  .object({
    ...serviceEnv,
    /** Where to connect, as core's own role (hk_core_app), like core itself. */
    DATABASE_URL: env.url(['postgres:', 'postgresql:']),
    /** Where the queues are, that core's events are handed to. */
    REDIS_URL: env.url(['redis:', 'rediss:']),
    /** The bucket core's files are in, and its region. */
    S3_BUCKET: env.text(),
    S3_REGION: env.text(),
    /** Left out for Amazon S3. Set for any other S3-compatible service. */
    S3_ENDPOINT: env.url(['http:', 'https:']).optional(),
    /**
     * Both or neither. Left out, the SDK finds credentials itself: on AWS,
     * the role the worker runs as, with no long-lived key.
     */
    S3_ACCESS_KEY_ID: env.text().optional(),
    S3_SECRET_ACCESS_KEY: env.text().optional(),
    /**
     * The bucket the head of every audit chain is saved in (ADR 0075), in
     * the same region and service as S3_BUCKET. Made with Object Lock on;
     * the worker checks nothing until it is.
     */
    AUDIT_HEADS_BUCKET: env.text(),
  })
  .superRefine((config, context) => {
    const id = config.S3_ACCESS_KEY_ID !== undefined;
    const secret = config.S3_SECRET_ACCESS_KEY !== undefined;
    if (id !== secret) {
      context.addIssue({
        code: 'custom',
        path: [id ? 'S3_SECRET_ACCESS_KEY' : 'S3_ACCESS_KEY_ID'],
        message:
          'must be given with S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY both, or neither',
      });
    }
  });

export type WorkerConfig = Readonly<z.output<typeof schema>>;

/** Reads the worker's configuration. Throws a ConfigError that names every bad variable, never a value. */
export const readWorkerConfig = (environment: Environment): WorkerConfig =>
  loadConfig(schema, environment);
