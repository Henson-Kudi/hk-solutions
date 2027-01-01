import {
  ADMIN_GATEWAY_FORWARD_SCOPE,
  ADMIN_GATEWAY_SCOPES,
  ADMIN_GATEWAY_SERVICE,
  GATEWAY_FORWARD_SCOPE,
  GATEWAY_SCOPES,
  GATEWAY_SERVICE,
} from '@hk/contracts/core-api';
import { assembleCore } from '@hk/core/assembly';
import type { MessengerOptions } from '@hk/core/comms/application';
import type { PasskeyVerifier, SecretBox } from '@hk/core/identity/application';
import {
  createSecretBox,
  parseSecretBoxKeys,
} from '@hk/core/identity/infra-totp';
import { createWebAuthnVerifier } from '@hk/core/identity/infra-webauthn';
import { createSmtpEmailSender } from '@hk/core/comms/infra-smtp';
import type { PdfRenderer } from '@hk/core/documents/application';
import { createGotenbergPdfRenderer } from '@hk/core/documents/infra-gotenberg';
import type { FileStorage } from '@hk/core/files/application';
import {
  createNodeSha256,
  createS3Client,
  S3FileStorage,
} from '@hk/core/files/infra-s3';
import { CORE_SCHEMA, coreTables } from '@hk/core/schema';
import { aePack } from '@hk/country-packs/ae';
import { cmPack } from '@hk/country-packs/cm';
import { createPackRegistry } from '@hk/country-packs/kernel';
import {
  createDatabase,
  createMigrationsCheck,
  type Migration,
} from '@hk/platform/db';
import {
  createIdempotency,
  createRequestFingerprint,
  type RequestFingerprint,
} from '@hk/platform/idempotency';
import {
  createServiceScopeRegistry,
  createStepUpSigner,
  createStepUpVerifier,
  createTokenVerifier,
  type PrivateJwk,
  type PublicJwk,
} from '@hk/platform/internal-auth';
import type { Logger } from '@hk/platform/logger';
import { HealthRegistry, createMetrics } from '@hk/platform/observability';
import { createUuidV7Generator, systemClock } from '@hk/platform/universal';
import { CORE_STEP_UP_ACTIONS } from '@hk/contracts/core-api';
import { pgSchema } from 'drizzle-orm/pg-core';
import type { CoreAppParts } from './app.module';
import { waivesStepUp } from '../identity/step-up-waiver';
import { secretBytes, type CoreConfig } from './config';

/** The name other services address core by, in a token's audience. */
export const SERVICE_NAME = 'core';

/** What a deployment decides, as the parts need it. */
export interface CoreSettings {
  /** Where to connect, as core's own role. */
  databaseUrl: string;
  /** The schema core's tables are in: "core", except in a test. */
  schema: string;
  /** The migrations this release was built with. */
  migrations: readonly Migration[];
  otpSecret: Uint8Array;
  /** The key of the registration index's fingerprints (ADR 0141). */
  registrationIndexKey: Uint8Array;
  appName: string;
  /** The address an invited person opens, around the invite's token (ADR 0084). */
  inviteLink: (token: string) => string;
  /** The cancel link of a recovery notice, around its token (ADR 0090). */
  recoveryLink: (token: string) => string;
  /** The cancel link of a phone number or email change, around its token (ADR 0092). */
  identifierChangeLink: (token: string) => string;
  /** The address a member of HK's staff opens to join, around the token (ADR 0120). */
  staffInviteLink: (token: string) => string;
  /** Checks passkey ceremonies, or null when passkeys are off (ADR 0085). */
  passkeyVerifier: PasskeyVerifier | null;
  /** The key core signs step-up tokens with (ADR 0086). A secret. */
  stepUpSigningKey: PrivateJwk;
  /** Seals the authenticator apps' secrets (ADR 0087). */
  authenticatorSecrets: SecretBox;
  /**
   * The keyed fingerprint of a request (ADR 0089). One function for the
   * idempotency layer, the step-up guard and the start of a step-up, so that
   * all three agree.
   */
  requestFingerprint: RequestFingerprint;
  /** Whose tokens core accepts, by service name. Public keys only. */
  trustedIssuers: Readonly<Record<string, readonly PublicJwk[]>>;
  /** What each service may ask core for, by service name. */
  serviceScopes: Readonly<Record<string, readonly string[]>>;
  /** How messages leave: one sender per channel the deployment has. */
  senders: MessengerOptions;
  billingSettings: {
    priceMoveNoticeDays: number;
    renewalLeadDays: number;
    chargeValidDays: number;
    expiryMarginHours: number;
  };
  /** Makes PDFs, or null where core has no PDF service (ADR 0111). */
  pdfRenderer: PdfRenderer | null;
  /** Where files' bytes are, or null where core has no object store (ADR 0112). */
  fileStorage: FileStorage | null;
}

/** The object store of the configuration, or null when it names none. */
const fileStorageOf = (config: CoreConfig): FileStorage | null =>
  config.S3_BUCKET === undefined || config.S3_REGION === undefined
    ? null
    : new S3FileStorage({
        client: createS3Client({
          region: config.S3_REGION,
          ...(config.S3_ENDPOINT === undefined
            ? {}
            : { endpoint: config.S3_ENDPOINT }),
          ...(config.S3_ACCESS_KEY_ID === undefined ||
          config.S3_SECRET_ACCESS_KEY === undefined
            ? {}
            : {
                accessKeyId: config.S3_ACCESS_KEY_ID,
                secretAccessKey: config.S3_SECRET_ACCESS_KEY,
              }),
        }),
        bucket: config.S3_BUCKET,
      });

export const settingsFrom = (
  config: CoreConfig,
  migrations: readonly Migration[],
): CoreSettings => ({
  databaseUrl: config.DATABASE_URL,
  schema: CORE_SCHEMA,
  migrations,
  otpSecret: secretBytes(config.IDENTITY_OTP_SECRET),
  registrationIndexKey: secretBytes(config.REGISTRATION_INDEX_KEY),
  appName: config.APP_NAME,
  // After "#": a browser never sends it to a server, so the token stays out
  // of web servers' logs and of the Referer header.
  inviteLink: (token) => `${config.INVITE_LINK_BASE}#${token}`,
  recoveryLink: (token) => `${config.RECOVERY_LINK_BASE}#${token}`,
  identifierChangeLink: (token) =>
    `${config.IDENTIFIER_CHANGE_LINK_BASE}#${token}`,
  staffInviteLink: (token) => `${config.STAFF_INVITE_LINK_BASE}#${token}`,
  // Off until the domain is set. The verifier refuses, at start, a domain
  // or origin that could not work or would be unsafe.
  passkeyVerifier:
    config.PASSKEY_RP_ID && config.PASSKEY_ORIGINS
      ? createWebAuthnVerifier({
          rpId: config.PASSKEY_RP_ID,
          rpName: config.APP_NAME,
          origins: config.PASSKEY_ORIGINS,
        })
      : null,
  stepUpSigningKey: config.IDENTITY_STEP_UP_SIGNING_KEY as PrivateJwk,
  authenticatorSecrets: createSecretBox(
    parseSecretBoxKeys(config.IDENTITY_TOTP_KEY),
  ),
  requestFingerprint: createRequestFingerprint(
    secretBytes(config.REQUEST_FINGERPRINT_KEY),
  ),
  trustedIssuers: config.INTERNAL_AUTH_TRUSTED_KEYS,
  // Each scope is added here with the route that needs it.
  serviceScopes: {
    [GATEWAY_SERVICE]: [
      ...Object.values(GATEWAY_SCOPES),
      // On the requests it forwards with no session (ADR 0079).
      GATEWAY_FORWARD_SCOPE,
    ],
    // HK's staff's own gateway (ADR 0121): its one question, and the
    // requests it forwards with no staff session. Nothing of the merchant
    // gateway's, and the merchant gateway nothing of these.
    [ADMIN_GATEWAY_SERVICE]: [
      ...Object.values(ADMIN_GATEWAY_SCOPES),
      ADMIN_GATEWAY_FORWARD_SCOPE,
    ],
  },
  // Email over SMTP when it is set up (ADR 0083). SMS and WhatsApp wait
  // for their providers.
  senders: config.SMTP_URL
    ? {
        email: createSmtpEmailSender({
          url: config.SMTP_URL,
          from: config.EMAIL_FROM as string,
          requireTls: config.SMTP_REQUIRE_TLS,
        }),
      }
    : {},
  billingSettings: {
    priceMoveNoticeDays: config.BILLING_PRICE_MOVE_NOTICE_DAYS,
    renewalLeadDays: config.BILLING_RENEWAL_LEAD_DAYS,
    chargeValidDays: config.BILLING_CHARGE_VALID_DAYS,
    expiryMarginHours: config.BILLING_EXPIRY_MARGIN_HOURS,
  },
  // PDFs from Gotenberg (ADR 0043) when it is set up; otherwise a PDF is
  // answered "not now" (ADR 0111).
  pdfRenderer: config.GOTENBERG_URL
    ? createGotenbergPdfRenderer({ url: config.GOTENBERG_URL })
    : null,
  // Files in the object store core-worker clears up after (ADR 0112).
  fileStorage: fileStorageOf(config),
});

/** The public half of a private key: the key without its secret part. */
const publicHalfOf = (key: PrivateJwk): PublicJwk => {
  const { kty, crv, kid, x, y } = key;
  return { kty, crv, kid, x, y } as PublicJwk;
};

/**
 * Makes everything the server is made of. Nothing is connected to yet: the
 * database's pool opens a connection when one is first needed.
 */
export const createCoreParts = (
  settings: CoreSettings,
  logger: Logger,
): CoreAppParts => {
  const database = createDatabase({
    url: settings.databaseUrl,
    name: SERVICE_NAME,
    logger,
  });
  const tables = coreTables(pgSchema(settings.schema));

  // Step-up tokens (ADR 0086): core signs them, and checks them with the
  // public half of the same key on its own step-up routes.
  const stepUpSigner = createStepUpSigner({
    issuer: SERVICE_NAME,
    privateJwk: settings.stepUpSigningKey,
  });
  const stepUpVerifier = createStepUpVerifier({
    audience: SERVICE_NAME,
    trustedIssuers: {
      [SERVICE_NAME]: [publicHalfOf(settings.stepUpSigningKey)],
    },
  });

  const core = assembleCore({
    database,
    tables,
    // Every country this build knows.
    packs: createPackRegistry([cmPack, aePack]),
    registrationIndexKey: settings.registrationIndexKey,
    clock: systemClock,
    newId: createUuidV7Generator(),
    identity: {
      otpSecret: settings.otpSecret,
      appName: settings.appName,
      inviteLink: settings.inviteLink,
      staffInviteLink: settings.staffInviteLink,
      recoveryLink: settings.recoveryLink,
      identifierChangeLink: settings.identifierChangeLink,
      // Security alerts and undelivered recovery notices (ADR 0090).
      warn: (message, fields) => logger.warn(message, fields),
      passkeyVerifier: settings.passkeyVerifier,
      stepUp: {
        tokens: { issue: (grant) => stepUpSigner.sign(grant) },
        // The one the guard and the idempotency layer take (ADR 0089).
        fingerprint: settings.requestFingerprint,
      },
      authenticatorSecrets: settings.authenticatorSecrets,
    },
    senders: settings.senders,
    billingSettings: settings.billingSettings,
    pdfRenderer: settings.pdfRenderer,
    files:
      settings.fileStorage === null
        ? null
        : { storage: settings.fileStorage, createHasher: createNodeSha256 },
  });

  const health = new HealthRegistry({
    // The report itself says only "failed". Why is here.
    onFailure: (check, error) => {
      logger.warn('health check failed', { check: check.name, err: error });
    },
  })
    .register({
      name: 'postgres',
      kind: 'readiness',
      check: () => database.ping(),
    })
    .register(
      createMigrationsCheck({
        name: SERVICE_NAME,
        url: settings.databaseUrl,
        schema: settings.schema,
        migrations: settings.migrations,
      }),
    );

  return {
    logger,
    health,
    metrics: createMetrics({ service: SERVICE_NAME }),
    verifier: createTokenVerifier({
      audience: SERVICE_NAME,
      trustedIssuers: settings.trustedIssuers,
      scopes: createServiceScopeRegistry(settings.serviceScopes),
    }),
    stepUp: {
      verifier: stepUpVerifier,
      actions: CORE_STEP_UP_ACTIONS,
      fingerprint: settings.requestFingerprint,
      waive: waivesStepUp(systemClock),
    },
    idempotency: createIdempotency({
      database,
      table: tables.idempotencyKeys,
      fingerprint: settings.requestFingerprint,
    }),
    core,
    close: () => database.close(),
  };
};
