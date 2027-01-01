import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * A stack of its own for the end-to-end test: its own Compose project, its
 * own ports, throwaway keys, and volumes deleted at the end. A developer's
 * stack (pnpm stack:up) keeps running beside it.
 */
const ROOT = resolve(__dirname, '../../..');
const PROJECT = 'hk-e2e';

/**
 * A port from the environment, or the one given. A machine where another
 * program holds a port sets HK_E2E_<NAME>_PORT for that one alone:
 * HK_E2E_OBJECT_STORE_PORT=9191.
 */
const portOf = (name: string, fallback: number): number => {
  const variable = `HK_E2E_${name}_PORT`;
  const set = process.env[variable];
  if (set === undefined || set === '') return fallback;
  const port = Number(set);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(
      `${variable} is not a port: a whole number from 1 to 65535.`,
    );
  }
  return port;
};

/** The ports on 127.0.0.1, away from those of a developer's own stack. */
export const PORTS = {
  postgres: portOf('POSTGRES', 54330),
  redis: portOf('REDIS', 63800),
  objectStore: portOf('OBJECT_STORE', 9091),
  gotenberg: portOf('GOTENBERG', 30101),
  smtp: portOf('SMTP', 11026),
  mailpit: portOf('MAILPIT', 18026),
  core: portOf('CORE', 3110),
  worker: portOf('WORKER', 3210),
  gateway: portOf('GATEWAY', 3310),
  adminGateway: portOf('ADMIN_GATEWAY', 3410),
  // The built web app, served beside the stack (web.ts).
  web: portOf('WEB', 4310),
} as const;

const environment = (): NodeJS.ProcessEnv => ({
  ...process.env,
  HK_PG_PORT: String(PORTS.postgres),
  HK_REDIS_PORT: String(PORTS.redis),
  HK_S3_PORT: String(PORTS.objectStore),
  HK_GOTENBERG_PORT: String(PORTS.gotenberg),
  HK_SMTP_PORT: String(PORTS.smtp),
  HK_MAILPIT_PORT: String(PORTS.mailpit),
  HK_CORE_PORT: String(PORTS.core),
  HK_WORKER_PORT: String(PORTS.worker),
  HK_GATEWAY_PORT: String(PORTS.gateway),
  HK_ADMIN_GATEWAY_PORT: String(PORTS.adminGateway),
});

export interface Stack {
  /** Where core's database is, as core's own role logs in to it. */
  coreDatabaseUrl: string;
  /** Stops it and deletes its data and keys. */
  stop(): void;
}

const stack = (command: 'up' | 'down', envFile: string, extra: string[]) => {
  const done = spawnSync(
    process.execPath,
    [
      join(ROOT, 'tools/scripts/stack.mjs'),
      command,
      '--project',
      PROJECT,
      '--secrets',
      envFile,
      ...extra,
    ],
    { cwd: ROOT, env: environment(), stdio: 'inherit' },
  );
  if (done.status !== 0) {
    throw new Error(`stack ${command} failed`);
  }
};

/** Starts the stack from the apps already built (nx run e2e:e2e builds them first). */
export const startStack = (): Stack => {
  // Made by stack.mjs on the first "up", deleted with the stack.
  const envFile = join(tmpdir(), `hk-e2e-${randomUUID()}.env`);
  const stop = () => {
    try {
      stack('down', envFile, ['--volumes']);
    } finally {
      rmSync(envFile, { force: true });
    }
  };
  try {
    stack('up', envFile, ['--no-build']);
  } catch (error) {
    stop();
    throw error;
  }
  return {
    // The local password Compose gives core's role (docker-compose.yml).
    coreDatabaseUrl: `postgres://hk_core_app:local-core@127.0.0.1:${PORTS.postgres}/hk`, // gitleaks:allow (a local value, as in docker-compose.yml)
    stop,
  };
};
