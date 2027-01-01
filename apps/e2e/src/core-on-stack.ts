import {
  createFakePasskeyVerifier,
  testSecretBox,
  testStepUpSigning,
} from '@hk/core/identity/application';
import { randomBytes } from 'node:crypto';
import { assembleCore, type Core } from '@hk/core/assembly';
import {
  createFakeEmailSender,
  createFakeSmsSender,
} from '@hk/core/comms/application';
import { CORE_SCHEMA, coreTables } from '@hk/core/schema';
import { cmPack } from '@hk/country-packs/cm';
import { createPackRegistry } from '@hk/country-packs/kernel';
import type { Database } from '@hk/platform/db';
import { createUuidV7Generator, systemClock } from '@hk/platform/universal';
import { pgSchema } from 'drizzle-orm/pg-core';

export interface CoreOnStack {
  core: Core;
  /** The texts core's code sent from here: the stack's core has its own. */
  sms: ReturnType<typeof createFakeSmsSender>;
}

/**
 * Core's own code, on the stack's database as core's own role: it makes
 * what no route makes yet (a person with a phone, a passkey, a business),
 * the way the onboarding journey does. The stack's services then serve
 * it over HTTP.
 */
export const coreOnStack = (database: Database): CoreOnStack => {
  const sms = createFakeSmsSender();
  const core = assembleCore({
    database,
    tables: coreTables(pgSchema(CORE_SCHEMA)),
    packs: createPackRegistry([cmPack]),
    registrationIndexKey: randomBytes(32),
    clock: systemClock,
    newId: createUuidV7Generator(),
    identity: {
      // Only for the codes made here: the stack's core has its own.
      otpSecret: randomBytes(32),
      passwordHashing: { memoryKiB: 64, passes: 2, parallelism: 1 },
      appName: 'HK',
      inviteLink: (token) => `https://app.example.com/invite#${token}`,
      staffInviteLink: (token) => `https://admin.example.com/join#${token}`,
      recoveryLink: (token) => `https://app.example.com/recovery#${token}`,
      identifierChangeLink: (token) =>
        `https://app.example.com/identifier-change#${token}`,
      // Not what these tests are about.
      warn: () => undefined,
      // Stands in for WebAuthn: an owner needs a passkey (ADR 0094).
      passkeyVerifier: createFakePasskeyVerifier(),
      // Not what these tests are about (ADR 0086).
      stepUp: testStepUpSigning,
      authenticatorSecrets: testSecretBox,
    },
    senders: { sms, email: createFakeEmailSender() },
    billingSettings: {
      priceMoveNoticeDays: 30,
      renewalLeadDays: 7,
      chargeValidDays: 7,
      expiryMarginHours: 48,
    },
  });
  return { core, sms };
};

/** The six-digit code in the last text core's code sent from here. */
export const lastCode = (sms: CoreOnStack['sms']): string =>
  /\b(\d{6})\b/.exec(sms.last()?.text ?? '')?.[1] ?? '';
