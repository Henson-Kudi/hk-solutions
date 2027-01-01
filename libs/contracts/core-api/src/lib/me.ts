import { z } from 'zod';
import { passkeyResponse, recoveryView, secondStepMethod } from './identity';

/**
 * A person's own account, signed in, in no business (ADR 0079, ADR 0081,
 * ADR 0082).
 *
 * All under /me, a prefix of the `account` kind: the gateway asks core
 * whose session the request carries, and forwards a person token naming
 * the person and the session. A client reaches them at /v1/me/....
 */
export const ME_PREFIX = '/me';

export const CORE_ME_ROUTES = {
  /** GET: the person's live sessions, this one marked. */
  sessions: '/me/sessions',
  /** DELETE: ends one of the person's sessions: another device. */
  session: '/me/sessions/:sessionId',
  /** POST: ends this session. */
  signOut: '/me/sign-out',
  /** POST: ends every session but this one. */
  signOutOthers: '/me/sign-out-others',
  /**
   * PUT: changes the password, or sets a first one, after a step-up
   * (`core.password.change`, ADR 0088).
   */
  password: '/me/password',
  /**
   * GET: the businesses the person can enter now, by name. POST: creates
   * one, with the person as its owner (ADR 0098).
   */
  businesses: '/me/businesses',
  /**
   * POST: which of the registration numbers given another of the person's
   * own businesses already has, to warn before they are saved (ADR 0139).
   * A POST, so the numbers never sit in an address. Stores nothing.
   */
  registrationCheck: '/me/registration-check',
  /** POST: takes up an invite, with the token from its link (ADR 0084). */
  acceptInvite: '/me/invites/accept',
  /** POST: starts adding a passkey: the options for the device (ADR 0085). */
  passkeyRegistrationOptions: '/me/passkeys/registration-options',
  /** POST: adds the passkey the device made. GET: the person's passkeys. */
  passkeys: '/me/passkeys',
  /** PATCH: renames a passkey. DELETE: removes it. */
  passkey: '/me/passkeys/:passkeyId',
  /** POST: starts a step-up for a sensitive action (ADR 0086). */
  stepUp: '/me/step-up',
  /** POST: proves it, and receives the step-up token. */
  verifyStepUp: '/me/step-up/:stepUpId/verify',
  /**
   * The authenticator app (ADR 0087). GET: whether it is on. POST: turns
   * on the one set up and checked, after a step-up. DELETE: removes it and
   * every backup code, after a step-up.
   */
  authenticator: '/me/authenticator',
  /** POST: a new secret and backup codes to set it up with, shown once. */
  authenticatorSetup: '/me/authenticator/setup',
  /** POST: a code from the app, proving it holds the secret. */
  authenticatorCheck: '/me/authenticator/check',
  /** POST: new backup codes, shown once, not yet working. */
  newBackupCodes: '/me/authenticator/backup-codes/new',
  /** POST: the new backup codes replace the old ones, after a step-up. */
  backupCodes: '/me/authenticator/backup-codes',
  /**
   * A recovery of the account under way (ADR 0087, ADR 0090). GET: the
   * open one, or null. DELETE: cancels it; any session of the person may.
   */
  recovery: '/me/recovery',
  /**
   * POST: sends a code to a phone number or email to add or change to
   * (ADR 0092).
   */
  identifierCode: '/me/identifier/code',
  /**
   * PUT: adds or changes to it, with the code, after a step-up
   * (`core.identifier.change`). The old one is told and can cancel for
   * seven days.
   */
  identifier: '/me/identifier',
} as const;

/** Whether the authenticator app is on, and how many backup codes are left. */
export const authenticatorStatus = z.object({
  on: z.boolean(),
  /** ISO 8601, or null when it is off. */
  since: z.string().nullable(),
  backupCodesLeft: z.number().int().nonnegative(),
  /** Three or fewer left: ask the person to make new ones. */
  fewBackupCodesLeft: z.boolean(),
});
export type AuthenticatorStatus = z.infer<typeof authenticatorStatus>;

/**
 * Shown once and never again: the secret, for typing into the app or as a
 * QR code of `uri`, and ten backup codes to write down. Nothing is on until
 * a code from the app is checked and the authenticator is turned on.
 */
export const preparedAuthenticator = z.object({
  secret: z.string(),
  /** The otpauth:// address to show as a QR code. */
  uri: z.string(),
  backupCodes: z.array(z.string()),
  /** ISO 8601. Check and turn on before this, or set up again. */
  expiresAt: z.string(),
});
export type PreparedAuthenticator = z.infer<typeof preparedAuthenticator>;

export const checkAuthenticatorRequest = z.strictObject({
  code: z.string().regex(/^[0-9]{6}$/),
});
export type CheckAuthenticatorRequest = z.infer<
  typeof checkAuthenticatorRequest
>;

/** New backup codes, shown once. The old ones work until these replace them. */
export const preparedBackupCodes = z.object({
  backupCodes: z.array(z.string()),
  /** ISO 8601. Replace the old ones before this, or make new ones again. */
  expiresAt: z.string(),
});
export type PreparedBackupCodes = z.infer<typeof preparedBackupCodes>;

/** Adds the passkey the device made, answering the registration options. */
export const addPasskeyRequest = z.strictObject({
  challengeId: z.uuid(),
  response: passkeyResponse,
  /** What the person calls it: "Ada's phone". The device's own name when left out. */
  name: z.string().max(200).nullable().optional(),
});
export type AddPasskeyRequest = z.infer<typeof addPasskeyRequest>;

/** A passkey as its owner sees it. No key material. */
export const passkeySummary = z.object({
  id: z.uuid(),
  name: z.string(),
  /** ISO 8601. */
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  /** True when it is synced across the person's devices. */
  multiDevice: z.boolean(),
  backedUp: z.boolean(),
});
export type PasskeySummary = z.infer<typeof passkeySummary>;

/** The person's passkeys, oldest first. */
export const myPasskeys = z.object({ passkeys: z.array(passkeySummary) });
export type MyPasskeys = z.infer<typeof myPasskeys>;

export const renamePasskeyRequest = z.strictObject({
  name: z.string().min(1).max(200),
});
export type RenamePasskeyRequest = z.infer<typeof renamePasskeyRequest>;

export const sessionSummary = z.object({
  id: z.uuid(),
  /** How the session was signed in: "password", "otp" or "passkey". */
  method: z.enum(['password', 'otp', 'passkey']),
  /** The second step the sign-in finished with, or null (ADR 0088). */
  secondStep: secondStepMethod.nullable(),
  deviceName: z.string().nullable(),
  /** ISO 8601. */
  createdAt: z.string(),
  /** ISO 8601. */
  lastUsedAt: z.string(),
  /** True for the session the request came with. */
  current: z.boolean(),
});
export type SessionSummary = z.infer<typeof sessionSummary>;

/** The person's live sessions, most recently used first. */
export const mySessions = z.object({ sessions: z.array(sessionSummary) });
export type MySessions = z.infer<typeof mySessions>;

export const sessionsEnded = z.object({ ended: z.number().int().min(0) });
export type SessionsEnded = z.infer<typeof sessionsEnded>;

/**
 * Only the new password (ADR 0088): the step-up `core.password.change`
 * proves the person first, with a passkey, the authenticator app, the
 * current password and a code, or a code for an account with none. Every
 * other session ends; this one stays.
 */
export const changePasswordRequest = z.strictObject({
  newPassword: z.string().min(1).max(1024),
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequest>;

/**
 * A business in the person's list: what a business switcher shows
 * (ADR 0082). One still being set up is listed for its owner only.
 */
export const myBusiness = z.object({
  businessId: z.uuid(),
  tenantId: z.uuid(),
  name: z.string(),
  /** ISO 3166-1 alpha-2: "CM". */
  country: z.string().length(2),
  /** ISO 4217: "XAF". */
  currency: z.string().length(3),
  /** SETUP while the owner sets it up; ACTIVE once it is open. */
  status: z.enum(['SETUP', 'ACTIVE']),
  isOwner: z.boolean(),
  /** The built-in role ("owner", "manager" …), or null for one the business made. */
  roleKey: z.string().nullable(),
});
export type MyBusiness = z.infer<typeof myBusiness>;

export const myBusinesses = z.object({ businesses: z.array(myBusiness) });
export type MyBusinesses = z.infer<typeof myBusinesses>;

/** The open recovery of the account, if any (ADR 0090). */
export const openRecovery = z.object({
  recovery: recoveryView.nullable(),
});
export type OpenRecovery = z.infer<typeof openRecovery>;
