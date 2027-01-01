import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createSecretBox } from '@hk/core/identity/infra-totp';
import type { Migration } from '@hk/platform/db';
import { createRequestFingerprint } from '@hk/platform/idempotency';
import { readCoreConfig } from './config';
import { SERVICE_NAME, settingsFrom } from './core-parts';

/**
 * From the environment to what the parts are made with. The server's start
 * is the only caller, so nothing else would notice two settings swapped.
 * Every value here is different from every other for that reason.
 */
const KEY = {
  kty: 'EC',
  crv: 'P-256',
  kid: 'gateway-1',
  x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU',
  y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0',
};

describe('what a deployment decides, handed to the parts', () => {
  const secret = randomBytes(40);
  const stepUpKey = {
    ...generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
      format: 'jwk',
    }),
    kid: 'step-up-1',
  };
  const totpKey = randomBytes(32);
  const oldTotpKey = randomBytes(32);
  const fingerprintKey = randomBytes(32);
  const migrations: Migration[] = [{ name: '0001_first', sql: 'select 1' }];
  const environment = {
    // Invented.
    DATABASE_URL: 'postgres://hk_core_app:spec-only@db.internal:5432/hk',
    IDENTITY_OTP_SECRET: secret.toString('base64'),
    APP_NAME: 'Zebra Books',
    INTERNAL_AUTH_TRUSTED_KEYS: JSON.stringify({ gateway: [KEY] }),
    IDENTITY_STEP_UP_SIGNING_KEY: JSON.stringify(stepUpKey),
    IDENTITY_TOTP_KEY: `totp-2:${totpKey.toString('base64')},totp-1:${oldTotpKey.toString('base64')}`,
    REQUEST_FINGERPRINT_KEY: fingerprintKey.toString('base64'),
    REGISTRATION_INDEX_KEY: randomBytes(32).toString('base64'),
    BILLING_PRICE_MOVE_NOTICE_DAYS: '31',
    BILLING_RENEWAL_LEAD_DAYS: '8',
    BILLING_CHARGE_VALID_DAYS: '5',
    BILLING_EXPIRY_MARGIN_HOURS: '36',
    INVITE_LINK_BASE: 'https://app.example.com/invite',
    RECOVERY_LINK_BASE: 'https://app.example.com/recovery',
    IDENTIFIER_CHANGE_LINK_BASE: 'https://app.example.com/identifier-change',
    STAFF_INVITE_LINK_BASE: 'https://admin.example.com/join',
  };
  const config = readCoreConfig(environment);

  const settings = settingsFrom(config, migrations);

  it('connects where it is told, to the schema called core', () => {
    expect(settings.databaseUrl).toBe(config.DATABASE_URL);
    expect(settings.schema).toBe('core');
  });

  it('compares the schema with the migrations it was built with', () => {
    expect(settings.migrations).toBe(migrations);
  });

  it('fingerprints requests under the bytes of its key (ADR 0089)', () => {
    const request = { params: {}, query: {}, body: { name: 'Till 1' } };
    expect(settings.requestFingerprint('POST /things', request)).toBe(
      createRequestFingerprint(fingerprintKey)('POST /things', request),
    );
    expect(settings.requestFingerprint('POST /things', request)).not.toBe(
      createRequestFingerprint(randomBytes(32))('POST /things', request),
    );
  });

  it('keys the one-time codes with the bytes of its secret', () => {
    expect(Buffer.from(settings.otpSecret)).toEqual(secret);
  });

  it("puts an invite's token after a # in the page it was given, where a browser keeps it (ADR 0084)", () => {
    expect(settings.inviteLink('tok_abc')).toBe(
      'https://app.example.com/invite#tok_abc',
    );
  });

  it("puts a recovery cancel token after a # in the page it was given, as an invite's (ADR 0091)", () => {
    expect(settings.recoveryLink('hkc_abc')).toBe(
      'https://app.example.com/recovery#hkc_abc',
    );
  });

  it("puts a change's cancel token after a # in the page it was given (ADR 0092)", () => {
    expect(settings.identifierChangeLink('hkx_abc')).toBe(
      'https://app.example.com/identifier-change#hkx_abc',
    );
  });

  it('signs step-up tokens with its own key, not one it trusts (ADR 0086)', () => {
    expect(settings.stepUpSigningKey).toEqual(stepUpKey);
  });

  it('seals authenticator secrets with the first key it is given, and opens with any (ADR 0087)', () => {
    const sealed = settings.authenticatorSecrets.seal('JBSWY3DPEHPK3PXP');
    expect(sealed.keyId).toBe('totp-2');
    expect(
      createSecretBox([{ id: 'totp-2', key: new Uint8Array(totpKey) }]).open(
        sealed,
      ),
    ).toBe('JBSWY3DPEHPK3PXP');
    const old = createSecretBox([
      { id: 'totp-1', key: new Uint8Array(oldTotpKey) },
    ]).seal('JBSWY3DPEHPK3PXP');
    expect(settings.authenticatorSecrets.open(old)).toBe('JBSWY3DPEHPK3PXP');
  });

  it('signs messages with its name', () => {
    expect(settings.appName).toBe('Zebra Books');
  });

  it('trusts the keys it was given, and no others', () => {
    expect(settings.trustedIssuers).toEqual({ gateway: [KEY] });
  });

  it('lets the gateway ask its two questions and forward requests with no session, the admin gateway its one and forward its own, and no other service ask anything', () => {
    // A scope is added with the route that needs it.
    expect(settings.serviceScopes).toEqual({
      gateway: [
        'identity.sessions:authenticate',
        'core.admissions:check',
        // ADR 0079: on the public requests it forwards.
        'core.public:forward',
      ],
      // ADR 0121: whose staff session a token is, and the staff requests
      // it forwards with no session. Nothing of the merchant gateway's.
      'admin-gateway': [
        'staff.sessions:authenticate',
        'core.staff-public:forward',
      ],
    });
  });

  it('has passkeys off when no domain is set for them (ADR 0085)', () => {
    expect(settings.passkeyVerifier).toBeNull();
  });

  it('checks passkeys for the domain it was given', async () => {
    const withPasskeys = settingsFrom(
      readCoreConfig({
        ...environment,
        PASSKEY_RP_ID: 'example.com',
        PASSKEY_ORIGINS: 'https://app.example.com',
      }),
      migrations,
    );
    const options = await withPasskeys.passkeyVerifier?.authenticationOptions();
    expect(options?.options).toMatchObject({ rpId: 'example.com' });
  });

  it('refuses to start with a passkey origin outside its domain', () => {
    expect(() =>
      settingsFrom(
        readCoreConfig({
          ...environment,
          PASSKEY_RP_ID: 'example.com',
          PASSKEY_ORIGINS: 'https://app.example.org',
        }),
        migrations,
      ),
    ).toThrow(/rpId or one of its subdomains/);
  });

  it('sends no message when no SMTP server is set: SMS and WhatsApp have no provider yet', () => {
    expect(settings.senders).toEqual({});
  });

  it('sends email over SMTP when a server is set (ADR 0083)', () => {
    const withSmtp = settingsFrom(
      readCoreConfig({
        ...environment,
        SMTP_URL: 'smtp://mail.internal:587',
        EMAIL_FROM: 'Zebra Books <no-reply@example.com>',
      }),
      migrations,
    );

    expect(Object.keys(withSmtp.senders)).toEqual(['email']);
    expect(withSmtp.senders.email?.channel).toBe('email');
  });

  it("takes each of HK's billing settings from its own variable", () => {
    expect(settings.billingSettings).toEqual({
      priceMoveNoticeDays: 31,
      renewalLeadDays: 8,
      chargeValidDays: 5,
      expiryMarginHours: 36,
    });
  });

  it('is called "core": what a token must be addressed to', () => {
    expect(SERVICE_NAME).toBe('core');
  });
});
