import {
  env,
  loadConfig,
  serviceEnv,
  type Environment,
} from '@hk/platform/config';
import { parseSecretBoxKeys } from '@hk/core/identity/infra-totp';
import { REGISTRATION_INDEX_KEY_MIN_BYTES } from '@hk/core/tenancy/infra-pg';
import { FINGERPRINT_KEY_MIN_BYTES } from '@hk/platform/idempotency';
import type { PublicJwk } from '@hk/platform/internal-auth';
import { z } from 'zod';

/** The fewest bytes a key for one-time codes may have (core/identity). */
const OTP_SECRET_MIN_BYTES = 32;

/**
 * A secret of at least `minimum` bytes, written as base64. It stays text
 * here, because a configuration is frozen and bytes cannot be: secretBytes
 * turns it into bytes where it is used.
 */
const base64Secret = (minimum: number): z.ZodType<string, string> =>
  z
    .string()
    // One check, so that one thing is said about it, and never the value.
    .refine(
      (text) =>
        /^[A-Za-z0-9+/]+={0,2}$/.test(text) &&
        Buffer.from(text, 'base64').length >= minimum,
      `must be at least ${minimum} bytes, written as base64`,
    );

/** The bytes of a secret read by base64Secret. */
export const secretBytes = (text: string): Uint8Array =>
  new Uint8Array(Buffer.from(text, 'base64'));

const jwk = z.looseObject({ kid: z.string().min(1) });

/**
 * The public keys of the services whose tokens core accepts, by service
 * name: `{"gateway":[{"kty":"EC","crv":"P-256","kid":"…","x":"…","y":"…"}]}`.
 * Whether each is a key core can use is checked where the keys are loaded.
 */
const trustedKeys = (): z.ZodType<Record<string, PublicJwk[]>, string> =>
  z
    .string()
    .transform((text, context): unknown => {
      try {
        return JSON.parse(text);
      } catch {
        context.addIssue({ code: 'custom', message: 'must be JSON' });
        return z.NEVER;
      }
    })
    .pipe(
      z.record(
        z.string().min(1),
        z.array(jwk).min(1),
        'must be an object of service names, each with a list of public keys',
      ),
    ) as unknown as z.ZodType<Record<string, PublicJwk[]>, string>;

/**
 * A private P-256 key as a JWK with a kid. Never logged: a config error
 * names the setting, not its value.
 */
const signingKey = (): z.ZodType<Record<string, unknown>, string> =>
  z
    .string()
    .transform((text, context): unknown => {
      try {
        return JSON.parse(text);
      } catch {
        context.addIssue({ code: 'custom', message: 'must be JSON' });
        return z.NEVER;
      }
    })
    .pipe(
      z.looseObject(
        {
          kty: z.literal('EC'),
          crv: z.literal('P-256'),
          kid: z.string().min(1),
          d: z.string().min(1),
          x: z.string().min(1),
          y: z.string().min(1),
        },
        'must be a private P-256 key as a JWK, with a kid',
      ),
    ) as unknown as z.ZodType<Record<string, unknown>, string>;

/**
 * The keys that seal the authenticator apps' secrets (ADR 0087), as
 * `id:base64` of 32 bytes, separated by commas: the first seals, every one
 * opens. Never logged: an error names the setting and, at most, a key's id.
 */
const totpKeys = (): z.ZodType<string, string> =>
  z.string().superRefine((text, context) => {
    try {
      parseSecretBoxKeys(text);
    } catch (error) {
      context.addIssue({ code: 'custom', message: (error as Error).message });
    }
  });

const days = (): z.ZodType<number, string> => env.integer({ min: 0, max: 366 });

const schema = z
  .object({
    ...serviceEnv,
    /** Where to connect, as core's own role (hk_core_app), which owns nothing. */
    DATABASE_URL: env.url(['postgres:', 'postgresql:']),
    /** Keys the one-time codes. Every copy of the server needs the same one. */
    IDENTITY_OTP_SECRET: base64Secret(OTP_SECRET_MIN_BYTES),
    /** The name people see in a message: "Your HK code is …". */
    APP_NAME: env.text().default('HK'),
    /** Whose tokens core accepts. Public keys only. */
    INTERNAL_AUTH_TRUSTED_KEYS: trustedKeys(),
    /**
     * The key core signs step-up tokens with (ADR 0086). A key of its own,
     * not the gateway's. Core checks the tokens with its public half; a
     * service that runs a step-up action is given that half.
     */
    IDENTITY_STEP_UP_SIGNING_KEY: signingKey(),
    /**
     * The keys the authenticator apps' secrets are sealed with (ADR 0087).
     * Every copy of the server needs the same ones. To change key, put the
     * new one first and keep the old one after it.
     */
    IDENTITY_TOTP_KEY: totpKeys(),
    /**
     * Keys the fingerprint of each request (ADR 0089): what the idempotency
     * and step-up tables keep of it, and what a step-up token carries. At
     * least 32 bytes, as base64. Every copy of core needs the same one, and
     * so does every service that runs a step-up action.
     */
    REQUEST_FINGERPRINT_KEY: base64Secret(FINGERPRINT_KEY_MIN_BYTES),
    /**
     * Keys the fingerprints of the registration index (ADR 0141): what HK's
     * staff compare to find an ID number held in several accounts, never
     * the number. At least 32 bytes, as base64. Every copy of core needs the
     * same one; after a change, run the backfill command again.
     */
    REGISTRATION_INDEX_KEY: base64Secret(REGISTRATION_INDEX_KEY_MIN_BYTES),
    /**
     * HK's own billing settings, in whole days. They have no default: what a
     * customer is charged and when is decided, not assumed.
     */
    BILLING_PRICE_MOVE_NOTICE_DAYS: days(),
    BILLING_RENEWAL_LEAD_DAYS: days(),
    BILLING_CHARGE_VALID_DAYS: days(),
    /**
     * Hours after a charge's expiry that the renewals scheduler waits before
     * it expires it (ADR 0077), up to 30 days. No default either.
     */
    BILLING_EXPIRY_MARGIN_HOURS: env.integer({ min: 0, max: 720 }),
    /**
     * Where email is sent, over SMTP (ADR 0083): smtp:// or smtps://, with
     * any user name and password in it. Left out, core sends no email, and an
     * email code cannot be sent.
     */
    SMTP_URL: env.url(['smtp:', 'smtps:']).optional(),
    /** Refuse to send unencrypted. Only a local catcher (Mailpit) sets it false. */
    SMTP_REQUIRE_TLS: env.boolean().default(true),
    /** Who email is from: "HK <no-reply@example.com>". Needed with SMTP_URL. */
    EMAIL_FROM: env.text().optional(),
    /**
     * Where Gotenberg makes PDFs (ADR 0043, ADR 0111): "http://gotenberg:3000".
     * Left out, core makes no PDF: one asked for is answered 503.
     */
    GOTENBERG_URL: env.url(['http:', 'https:']).optional(),
    /**
     * The bucket core's files are in, and its region (ADR 0112): the same
     * as core-worker's. Set together, or neither: left out, core stores no
     * file, and an upload or a file read is answered 503.
     */
    S3_BUCKET: env.text().optional(),
    S3_REGION: env.text().optional(),
    /** Left out for Amazon S3. Set for any other S3-compatible service. */
    S3_ENDPOINT: env.url(['http:', 'https:']).optional(),
    /**
     * Both or neither: left out, the SDK finds credentials itself (a role in
     * production). Never logged.
     */
    S3_ACCESS_KEY_ID: env.text().optional(),
    S3_SECRET_ACCESS_KEY: env.text().optional(),
    /**
     * The page an invited person opens (ADR 0084), such as
     * "https://app.example.com/invite". The invite's secret token follows
     * it after "#", which a browser never sends to a server. No default: a
     * link that goes nowhere would be sent to real people.
     */
    INVITE_LINK_BASE: env
      .url(['https:', 'http:'])
      .refine(
        (text) => !text.includes('#') && !text.includes('?'),
        'must not have a "#" or a "?" in it: the token goes after "#"',
      ),
    /**
     * The page a recovery notice's cancel link opens (ADR 0090), such as
     * "https://app.example.com/recovery". The secret token follows after
     * "#", as for an invite. No default, for the same reason.
     */
    RECOVERY_LINK_BASE: env
      .url(['https:', 'http:'])
      .refine(
        (text) => !text.includes('#') && !text.includes('?'),
        'must not have a "#" or a "?" in it: the token goes after "#"',
      ),
    /**
     * The page the cancel link of a phone number or email change opens (ADR
     * 0092), such as "https://app.example.com/identifier-change". The
     * secret token follows after "#". No default, for the same reason.
     */
    IDENTIFIER_CHANGE_LINK_BASE: env
      .url(['https:', 'http:'])
      .refine(
        (text) => !text.includes('#') && !text.includes('?'),
        'must not have a "#" or a "?" in it: the token goes after "#"',
      ),
    /**
     * The page a member of HK's staff opens to join (ADR 0120), on the admin
     * website, such as "https://admin.example.com/join". The invitation's
     * secret token follows after "#". No default, for the same reason.
     */
    STAFF_INVITE_LINK_BASE: env
      .url(['https:', 'http:'])
      .refine(
        (text) => !text.includes('#') && !text.includes('?'),
        'must not have a "#" or a "?" in it: the token goes after "#"',
      ),
    /**
     * The domain passkeys are bound to (ADR 0018, ADR 0085), such as
     * "hk.example": bare, lower case, the registrable domain so that every
     * subdomain shares the passkeys. ONE-WAY: changing it later means every
     * passkey must be registered again. Left out, passkeys are off.
     */
    PASSKEY_RP_ID: env.text().optional(),
    /**
     * Where a passkey response may come from, comma-separated:
     * "https://app.hk.example,android:apk-key-hash:...". Needed with
     * PASSKEY_RP_ID; each must be it or one of its subdomains.
     */
    PASSKEY_ORIGINS: env.list().optional(),
  })
  .refine(
    (config) =>
      config.SMTP_URL === undefined || config.EMAIL_FROM !== undefined,
    { path: ['EMAIL_FROM'], message: 'is needed when SMTP_URL is set' },
  )
  .refine(
    (config) =>
      (config.S3_BUCKET === undefined) === (config.S3_REGION === undefined),
    {
      path: ['S3_REGION'],
      message: 'and S3_BUCKET are set together, or neither is',
    },
  )
  .refine(
    (config) =>
      (config.S3_ACCESS_KEY_ID === undefined) ===
      (config.S3_SECRET_ACCESS_KEY === undefined),
    {
      path: ['S3_SECRET_ACCESS_KEY'],
      message:
        'must be given with S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY both, or neither',
    },
  )
  .refine(
    (config) =>
      (config.PASSKEY_RP_ID === undefined) ===
      (config.PASSKEY_ORIGINS === undefined ||
        config.PASSKEY_ORIGINS.length === 0),
    {
      path: ['PASSKEY_ORIGINS'],
      message: 'and PASSKEY_RP_ID are set together, or neither is',
    },
  );

export type CoreConfig = Readonly<z.output<typeof schema>>;

/** Reads core's configuration. Throws a ConfigError that names every bad variable, never a value. */
export const readCoreConfig = (environment: Environment): CoreConfig =>
  loadConfig(schema, environment);
