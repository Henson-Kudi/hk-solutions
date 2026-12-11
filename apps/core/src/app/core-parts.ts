import {
  GATEWAY_FORWARD_SCOPE,
  GATEWAY_SCOPES,
  GATEWAY_SERVICE,
} from '@hk/contracts/core-api';
import { assembleCore } from '@hk/core/assembly';
import type { MessengerOptions } from '@hk/core/comms/application';
import type { PasskeyVerifier } from '@hk/core/identity/application';
import { createWebAuthnVerifier } from '@hk/core/identity/infra-webauthn';
import { createSmtpEmailSender } from '@hk/core/comms/infra-smtp';
import { CORE_SCHEMA, coreTables } from '@hk/core/schema';
import { aePack } from '@hk/country-packs/ae';
import { cmPack } from '@hk/country-packs/cm';
import { createPackRegistry } from '@hk/country-packs/kernel';
import {
  createDatabase,
  createMigrationsCheck,
  type Migration,
} from '@hk/platform/db';
import { createIdempotency } from '@hk/platform/idempotency';
import {
  createServiceScopeRegistry,
  createTokenVerifier,
  type PublicJwk,
} from '@hk/platform/internal-auth';
import type { Logger } from '@hk/platform/logger';
import { HealthRegistry, createMetrics } from '@hk/platform/observability';
import { createUuidV7Generator, systemClock } from '@hk/platform/universal';
import { pgSchema } from 'drizzle-orm/pg-core';
import type { CoreAppParts } from './app.module';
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
  appName: string;
  /** The address an invited person opens, around the invite's token (ADR 0084). */
  inviteLink: (token: string) => string;
  /** Checks passkey ceremonies, or null when passkeys are off (ADR 0085). */
  passkeyVerifier: PasskeyVerifier | null;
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
}

export const settingsFrom = (
  config: CoreConfig,
  migrations: readonly Migration[],
): CoreSettings => ({
  databaseUrl: config.DATABASE_URL,
  schema: CORE_SCHEMA,
  migrations,
  otpSecret: secretBytes(config.IDENTITY_OTP_SECRET),
  appName: config.APP_NAME,
  // After "#": a browser never sends it to a server, so the token stays out
  // of web servers' logs and of the Referer header.
  inviteLink: (token) => `${config.INVITE_LINK_BASE}#${token}`,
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
  trustedIssuers: config.INTERNAL_AUTH_TRUSTED_KEYS,
  // Each scope is added here with the route that needs it.
  serviceScopes: {
    [GATEWAY_SERVICE]: [
      ...Object.values(GATEWAY_SCOPES),
      // On the requests it forwards with no session (ADR 0079).
      GATEWAY_FORWARD_SCOPE,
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
});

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

  const core = assembleCore({
    database,
    tables,
    // Every country this build knows.
    packs: createPackRegistry([cmPack, aePack]),
    clock: systemClock,
    newId: createUuidV7Generator(),
    identity: {
      otpSecret: settings.otpSecret,
      appName: settings.appName,
      inviteLink: settings.inviteLink,
      passkeyVerifier: settings.passkeyVerifier,
    },
    senders: settings.senders,
    billingSettings: settings.billingSettings,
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
    idempotency: createIdempotency({
      database,
      table: tables.idempotencyKeys,
    }),
    core,
    close: () => database.close(),
  };
};
