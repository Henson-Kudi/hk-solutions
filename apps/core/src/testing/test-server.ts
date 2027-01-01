import { randomBytes } from 'node:crypto';
import {
  ADMIN_GATEWAY_FORWARD_SCOPE,
  ADMIN_GATEWAY_SCOPES,
  GATEWAY_FORWARD_SCOPE,
  GATEWAY_SCOPES,
} from '@hk/contracts/core-api';
import {
  createFakeEmailSender,
  createFakeSmsSender,
} from '@hk/core/comms/application';
import { createFakePasskeyVerifier } from '@hk/core/identity/application';
import { createSecretBox } from '@hk/core/identity/infra-totp';
import { coreTables, type CoreTables } from '@hk/core/schema';
import { runMigrations, type Migration } from '@hk/platform/db';
import { createRequestFingerprint } from '@hk/platform/idempotency';
import {
  createTokenSigner,
  generateEs256KeyPair,
  type TokenSigner,
} from '@hk/platform/internal-auth';
import { createMemoryLogger, type MemoryLogger } from '@hk/platform/logger';
import {
  createTestSchema,
  type StartedObjectStore,
  type TestSchema,
} from '@hk/platform/testing';
import type { INestApplication, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CoreAppModule, type CoreAppParts } from '../app/app.module';
import { createGotenbergPdfRenderer } from '@hk/core/documents/infra-gotenberg';
import {
  createS3Client,
  ensureBucket,
  S3FileStorage,
} from '@hk/core/files/infra-s3';
import { createCoreParts, type CoreSettings } from '../app/core-parts';
import { setupCoreApp } from '../app/create-app';

/**
 * Core's server for a test: the app as it is served, on a throwaway schema
 * of a real PostgreSQL, with keys made for the test.
 *
 * The parts are made by createCoreParts and installed by setupCoreApp, the
 * same two functions the server uses. Only the settings differ, and a test
 * may add controllers of its own beside core's.
 */
export interface TestServer {
  app: INestApplication;
  parts: CoreAppParts;
  schema: TestSchema<CoreTables>;
  memory: MemoryLogger;
  /** Signs as the gateway, whose key core trusts. */
  gateway: TokenSigner;
  /** Signs as another service core trusts, allowed the scope "probe:read". */
  sales: TokenSigner;
  /** Signs as HK's staff's gateway (ADR 0121), whose key core trusts. */
  adminGateway: TokenSigner;
  /** Signs as the gateway with a key core was never given. */
  impostor: TokenSigner;
  /** Where text messages end up: nothing leaves the machine. */
  sms: ReturnType<typeof createFakeSmsSender>;
  /** Where emails end up: nothing leaves the machine. */
  email: ReturnType<typeof createFakeEmailSender>;
  /** Stops the app and drops the schema. */
  stop(): Promise<void>;
}

/** The scope the test's own service may ask for. */
export const PROBE_SCOPE = 'probe:read';

/** A migration small enough to apply in a test schema. */
export const firstMigration = (schema: string): Migration => ({
  name: '0001_first',
  sql: `create table ${schema}.spec_first (id int)`,
});

export interface TestServerOptions {
  /** Controllers of the test's own, served beside core's. */
  controllers?: Type<unknown>[];
  /**
   * The migrations the release "was built with", given the schema's name.
   * Those the schema "has had" are applied before the app is made. They
   * are the same unless a test says otherwise.
   */
  built?: (schema: string) => Migration[];
  applied?: (schema: string) => Migration[];
  /** Replaces settings, for a server that cannot reach its database. */
  settings?: (settings: CoreSettings) => CoreSettings;
}

/** The bucket core's tests keep files in. Keys carry each test's business. */
export const TEST_FILES_BUCKET = 'hk-core-test-files';

/** Core's test bucket in an object store, made if it is not there. */
export const testFileStorageIn = async (
  store: Omit<StartedObjectStore, 'stop'>,
): Promise<S3FileStorage> => {
  const client = createS3Client({
    endpoint: store.endpoint,
    region: store.region,
    accessKeyId: store.accessKeyId,
    secretAccessKey: store.secretAccessKey,
  });
  await ensureBucket(client, TEST_FILES_BUCKET);
  return new S3FileStorage({ client, bucket: TEST_FILES_BUCKET });
};

/**
 * The object store at HK_TEST_S3_ENDPOINT (pnpm infra:up); otherwise null,
 * and files answer 503, as on a server without one. A test about files
 * acquires a store itself (acquireObjectStore), which in CI starts one.
 */
const testFileStorage = async (): Promise<S3FileStorage | null> => {
  const endpoint = process.env['HK_TEST_S3_ENDPOINT'];
  if (!endpoint) return null;
  return testFileStorageIn({
    endpoint,
    region: process.env['HK_TEST_S3_REGION'] || 'us-east-1',
    // The test store takes any credentials. These are not secrets.
    accessKeyId: process.env['HK_TEST_S3_ACCESS_KEY'] || 'test',
    secretAccessKey: process.env['HK_TEST_S3_SECRET_KEY'] || 'test',
  });
};

export const startTestServer = async (
  adminUrl: string,
  options: TestServerOptions = {},
): Promise<TestServer> => {
  const schema = await createTestSchema({
    adminUrl,
    prefix: 'coreapp',
    define: (pgSchema) => coreTables(pgSchema),
  });
  const built = options.built ?? ((name) => [firstMigration(name)]);
  const applied = options.applied ?? built;

  // As the migrator does: as the owner of the schema.
  await schema.admin.query(`set role ${schema.name}_owner`);
  try {
    await runMigrations({
      client: schema.admin,
      schema: schema.name,
      migrations: applied(schema.name),
    });
  } finally {
    await schema.admin.query('reset role');
  }
  await schema.admin.query(
    `grant select on ${schema.name}.__migrations to ${schema.name}_app`,
  );

  const [gatewayKeys, salesKeys, impostorKeys, stepUpKeys, adminKeys] =
    await Promise.all([
      generateEs256KeyPair('gateway-spec'),
      generateEs256KeyPair('sales-spec'),
      generateEs256KeyPair('gateway-spec'),
      generateEs256KeyPair('step-up-spec'),
      generateEs256KeyPair('admin-gateway-spec'),
    ]);

  const memory = createMemoryLogger();
  const sms = createFakeSmsSender();
  const email = createFakeEmailSender();
  const settings: CoreSettings = {
    databaseUrl: schema.appUrl,
    schema: schema.name,
    migrations: built(schema.name),
    otpSecret: randomBytes(32),
    registrationIndexKey: randomBytes(32),
    appName: 'HK',
    inviteLink: (token) => `https://app.example.com/invite#${token}`,
    recoveryLink: (token) => `https://app.example.com/recovery#${token}`,
    identifierChangeLink: (token) =>
      `https://app.example.com/identifier-change#${token}`,
    staffInviteLink: (token) => `https://admin.example.com/join#${token}`,
    // Stands in for WebAuthn: the real verifier is tested in its own lib.
    passkeyVerifier: createFakePasskeyVerifier(),
    stepUpSigningKey: stepUpKeys.privateJwk,
    authenticatorSecrets: createSecretBox([
      { id: 'test', key: new Uint8Array(randomBytes(32)) },
    ]),
    requestFingerprint: createRequestFingerprint(
      new Uint8Array(randomBytes(32)),
    ),
    trustedIssuers: {
      gateway: [gatewayKeys.publicJwk],
      sales: [salesKeys.publicJwk],
      'admin-gateway': [adminKeys.publicJwk],
    },
    serviceScopes: {
      // As core-parts lists them for the gateway.
      gateway: [...Object.values(GATEWAY_SCOPES), GATEWAY_FORWARD_SCOPE],
      sales: [PROBE_SCOPE],
      // As core-parts lists them for the admin gateway (ADR 0121).
      'admin-gateway': [
        ...Object.values(ADMIN_GATEWAY_SCOPES),
        ADMIN_GATEWAY_FORWARD_SCOPE,
      ],
    },
    senders: { sms, email },
    billingSettings: {
      priceMoveNoticeDays: 30,
      renewalLeadDays: 7,
      chargeValidDays: 7,
      expiryMarginHours: 48,
    },
    // The real Gotenberg when the tests have one (pnpm infra:up); otherwise
    // PDFs answer 503, as on a server without one.
    pdfRenderer: process.env['HK_TEST_GOTENBERG_URL']
      ? createGotenbergPdfRenderer({
          url: process.env['HK_TEST_GOTENBERG_URL'],
        })
      : null,
    fileStorage: await testFileStorage(),
  };
  const parts = createCoreParts(
    options.settings ? options.settings(settings) : settings,
    memory.logger,
  );

  const moduleRef = await Test.createTestingModule({
    imports: [CoreAppModule.register(parts)],
    controllers: options.controllers ?? [],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  setupCoreApp(app, parts);
  await app.init();

  return {
    app,
    parts,
    schema,
    memory,
    gateway: createTokenSigner({
      issuer: 'gateway',
      privateJwk: gatewayKeys.privateJwk,
    }),
    sales: createTokenSigner({
      issuer: 'sales',
      privateJwk: salesKeys.privateJwk,
    }),
    adminGateway: createTokenSigner({
      issuer: 'admin-gateway',
      privateJwk: adminKeys.privateJwk,
    }),
    impostor: createTokenSigner({
      issuer: 'gateway',
      privateJwk: impostorKeys.privateJwk,
    }),
    sms,
    email,
    stop: async () => {
      await app.close();
      await schema.drop();
    },
  };
};
