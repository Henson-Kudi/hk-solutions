import { z } from 'zod';
import { codeChannel } from './identity';

/**
 * A person's own account, signed in, in no business (ADR 0079, ADR 0081).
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
  /** PUT: changes the password, or sets a first one. */
  password: '/me/password',
  /** POST: sends the code that lets an account with no password set one. */
  passwordCode: '/me/password-code',
} as const;

export const sessionSummary = z.object({
  id: z.uuid(),
  /** How the session was signed in: "password", "otp" or "passkey". */
  method: z.enum(['password', 'otp', 'passkey']),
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
 * An account with a password gives the current one. An account with none
 * (codes only) gives the code from /me/password-code. Every other session
 * ends; this one stays.
 */
export const changePasswordRequest = z.strictObject({
  currentPassword: z.string().min(1).max(1024).nullable().optional(),
  code: z.string().min(1).max(16).nullable().optional(),
  newPassword: z.string().min(1).max(1024),
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequest>;

export const passwordCodeRequest = z.strictObject({
  channel: codeChannel.nullable().optional(),
});
export type PasswordCodeRequest = z.infer<typeof passwordCodeRequest>;
