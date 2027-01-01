#!/usr/bin/env node
/**
 * The whole local stack, in Docker (plan row 3.11): PostgreSQL, Redis, the
 * object store and Gotenberg, the migrator, then core, its worker, the
 * gateway and the admin gateway.
 *
 *   pnpm stack:up                 builds the apps, then starts everything
 *   pnpm stack:down               stops the apps; PostgreSQL, Redis, the
 *                                 object store and Gotenberg keep running
 *   pnpm stack:down --all         stops everything, and keeps the data
 *   pnpm stack:down --volumes     stops everything, and deletes the data
 *
 * The apps have a Redis of their own (apps-redis), so that the stack and
 * the tests can run at once.
 *
 * The apps' secrets are written once to deploy/compose/.env.local, which is
 * gitignored: the signing keys of the gateway and of the admin gateway,
 * their public halves for core, and the key of the one-time codes. They are kept, so that a restart signs nobody
 * out. Delete the file to have new ones made.
 *
 * Options, for the end-to-end test: --project <name> runs a separate stack;
 * --secrets <path> keeps its secrets elsewhere (not --env-file, which Node
 * itself takes, wherever it is on the command line); --no-build uses the apps
 * already built. Ports come from the environment (HK_GATEWAY_PORT and the
 * rest, see docker-compose.yml).
 */
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const COMPOSE = join(ROOT, 'deploy/compose/docker-compose.yml');
const OVERRIDES = join(ROOT, 'deploy/compose/.env');
const APPS = ['migrator', 'core', 'core-worker', 'gateway', 'admin-gateway'];
const INFRA = ['postgres', 'redis', 'objectstore', 'gotenberg', 'mailpit'];
/** What stack:down stops by default: the apps, and their own Redis. */
const STACK_APPS = [
  'core',
  'core-worker',
  'gateway',
  'admin-gateway',
  'migrator',
  'bootstrap',
  'apps-redis',
];

const usage = () => {
  console.error(
    'Usage: node tools/scripts/stack.mjs up|down [--project <name>] [--secrets <path>] [--no-build] [--all] [--volumes]',
  );
  process.exit(2);
};

const [command, ...rest] = process.argv.slice(2);
if (command !== 'up' && command !== 'down') usage();
const options = {
  project: 'hk-solutions',
  envFile: null,
  build: true,
  all: false,
  volumes: false,
};
for (let i = 0; i < rest.length; i += 1) {
  const flag = rest[i];
  if (flag === '--project') options.project = rest[(i += 1)];
  else if (flag === '--secrets') options.envFile = resolve(rest[(i += 1)]);
  else if (flag === '--no-build') options.build = false;
  else if (flag === '--all') options.all = true;
  // Deleting the data means stopping what holds it.
  else if (flag === '--volumes') options.volumes = options.all = true;
  else usage();
}
const envFile = options.envFile ?? join(ROOT, 'deploy/compose/.env.local');

/** Runs a command in the repository, showing its output; stops here if it fails. */
const run = (program, args) => {
  const done = spawnSync(program, args, { cwd: ROOT, stdio: 'inherit' });
  if (done.status !== 0) {
    console.error(`stack: ${program} ${args[0]} failed`);
    process.exit(done.status ?? 1);
  }
};

/** A value in a Compose env file, as it is: nothing in it is expanded. */
const literal = (value) => `'${value}'`;

/** Writes the apps' secrets, once. The gateway signs with the private key; core holds the public one. */
/** Core's own key for step-up tokens (ADR 0086): not the gateway's. */
const stepUpKeyLine = () => {
  const { privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const key = {
    ...privateKey.export({ format: 'jwk' }),
    kid: `core-step-up-local-${randomUUID()}`,
    alg: 'ES256',
    use: 'sig',
  };
  return `HK_CORE_STEP_UP_KEY=${literal(JSON.stringify(key))}`;
};

/** The key core seals authenticator secrets with (ADR 0087). */
const totpKeyLine = () =>
  `HK_CORE_TOTP_KEY=${literal(`local-1:${randomBytes(32).toString('base64')}`)}`;

/** The key request fingerprints are made with (ADR 0089): shared by core and every service with step-up actions. */
const fingerprintKeyLine = () =>
  `HK_REQUEST_FINGERPRINT_KEY=${literal(randomBytes(32).toString('base64'))}`;

/** The key of the registration index's fingerprints (ADR 0141): core's alone. */
const registrationIndexKeyLine = () =>
  `HK_CORE_REGISTRATION_INDEX_KEY=${literal(randomBytes(32).toString('base64'))}`;

/** A P-256 key pair as JWKs, for a gateway to sign with and core to trust. */
const signingPair = (name) => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const use = {
    kid: `${name}-local-${randomUUID()}`,
    alg: 'ES256',
    use: 'sig',
  };
  return {
    signing: { ...privateKey.export({ format: 'jwk' }), ...use },
    trusted: { ...publicKey.export({ format: 'jwk' }), ...use },
  };
};

/** A value written with literal(), read back. */
const unliteral = (value) => value.replace(/^'(.*)'$/s, '$1');

/**
 * The admin gateway's key (ADR 0121), for a file made before it: its
 * private half on a line of its own, its public half added to what core
 * trusts. The gateway's own key stays, so nobody is signed out.
 */
const addAdminGatewayKey = (text) => {
  if (/^HK_ADMIN_GATEWAY_SIGNING_KEY=/m.test(text)) return text;
  const line = /^HK_CORE_TRUSTED_KEYS=(.*)$/m.exec(text);
  if (line === null) {
    console.error(
      `stack: ${envFile} has no HK_CORE_TRUSTED_KEYS. Delete it to have new keys made.`,
    );
    process.exit(1);
  }
  const trusted = JSON.parse(unliteral(line[1]));
  const admin = signingPair('admin-gateway');
  trusted['admin-gateway'] = [admin.trusted];
  return text
    .replace(
      line[0],
      () => `HK_CORE_TRUSTED_KEYS=${literal(JSON.stringify(trusted))}`,
    )
    .replace(
      /\n?$/,
      () =>
        `\nHK_ADMIN_GATEWAY_SIGNING_KEY=${literal(JSON.stringify(admin.signing))}\n`,
    );
};

/** Secrets added after the first file was written, with how each is made. */
const LATER_SECRETS = [
  { name: 'HK_CORE_STEP_UP_KEY', what: 'the step-up key', line: stepUpKeyLine },
  {
    name: 'HK_CORE_TOTP_KEY',
    what: 'the authenticator key',
    line: totpKeyLine,
  },
  {
    name: 'HK_REQUEST_FINGERPRINT_KEY',
    what: 'the request fingerprint key',
    line: fingerprintKeyLine,
  },
  {
    name: 'HK_CORE_REGISTRATION_INDEX_KEY',
    what: 'the registration index key',
    line: registrationIndexKeyLine,
  },
];

const ensureSecrets = () => {
  if (existsSync(envFile)) {
    // A file made before a secret was added gets the new one, and keeps
    // everything it has: nobody is signed out.
    let text = readFileSync(envFile, 'utf8');
    const withAdmin = addAdminGatewayKey(text);
    if (withAdmin !== text) {
      text = withAdmin;
      writeFileSync(envFile, text, { mode: 0o600 });
      console.log(`stack: the admin gateway's key added to ${envFile}`);
    }
    for (const secret of LATER_SECRETS) {
      if (new RegExp(`^${secret.name}=`, 'm').test(text)) continue;
      text = `${text.endsWith('\n') ? text : `${text}\n`}${secret.line()}\n`;
      writeFileSync(envFile, text, { mode: 0o600 });
      console.log(`stack: ${secret.what} added to ${envFile}`);
    }
    return;
  }
  const gateway = signingPair('gateway');
  const admin = signingPair('admin-gateway');
  const trusted = {
    gateway: [gateway.trusted],
    'admin-gateway': [admin.trusted],
  };
  writeFileSync(
    envFile,
    [
      '# Written by pnpm stack:up for this machine only. Never commit it.',
      '# Delete it to have new keys made: everyone is then signed out.',
      `HK_GATEWAY_SIGNING_KEY=${literal(JSON.stringify(gateway.signing))}`,
      `HK_ADMIN_GATEWAY_SIGNING_KEY=${literal(JSON.stringify(admin.signing))}`,
      `HK_CORE_TRUSTED_KEYS=${literal(JSON.stringify(trusted))}`,
      `HK_OTP_SECRET=${literal(randomBytes(32).toString('base64'))}`,
      ...LATER_SECRETS.map((secret) => secret.line()),
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  console.log(`stack: new keys written to ${envFile}`);
};

const compose = (args) => [
  'compose',
  '-f',
  COMPOSE,
  '-p',
  options.project,
  // A developer's own overrides (ports, passwords) first, then the secrets.
  ...(existsSync(OVERRIDES) ? ['--env-file', OVERRIDES] : []),
  ...(existsSync(envFile) ? ['--env-file', envFile] : []),
  '--profile',
  'apps',
  ...args,
];

if (command === 'up') {
  ensureSecrets();
  if (options.build) {
    // Nx through Node itself: no shell, on Windows either. Where its entry
    // point is, its own package.json says.
    const nxPackage = createRequire(join(ROOT, 'package.json')).resolve(
      'nx/package.json',
    );
    const nxBin = JSON.parse(readFileSync(nxPackage, 'utf8')).bin.nx;
    run(process.execPath, [
      join(dirname(nxPackage), nxBin),
      'run-many',
      '-t',
      'build',
      '-p',
      ...APPS,
    ]);
  }
  run('docker', compose(['up', '-d', '--wait', ...INFRA, 'apps-redis']));
  // On its own: "up --wait" counts a container that has ended as a failure.
  run('docker', compose(['run', '--rm', '--build', 'migrator']));
  run(
    'docker',
    compose([
      'up',
      '-d',
      '--build',
      '--wait',
      '--no-deps',
      'core',
      'core-worker',
      'gateway',
      'admin-gateway',
    ]),
  );
  console.log(
    `stack: ready. The gateway is on http://127.0.0.1:${process.env.HK_GATEWAY_PORT ?? '3300'}, the admin gateway on http://127.0.0.1:${process.env.HK_ADMIN_GATEWAY_PORT ?? '3400'}`,
  );
} else if (options.all) {
  run('docker', compose(['down', ...(options.volumes ? ['-v'] : [])]));
} else {
  // Only the apps: the tests keep their PostgreSQL and Redis.
  run('docker', compose(['rm', '--stop', '--force', ...STACK_APPS]));
}
