import { z } from 'zod';
import {
  CORE_AUTH_ROUTES,
  codeSent,
  secondStepMethod,
  sessionTokens,
} from './identity';
import { CORE_ME_ROUTES } from './me';

/**
 * A web client keeps its refresh token in a cookie the gateway sets, which
 * no script on the page can read (ADR 0131). It asks for this with a header
 * on each call below; desktop and mobile do not, and get the token in the
 * body as before, to keep in the system's own key store.
 */
export const REFRESH_COOKIE_HEADER = 'x-hk-refresh';
/** The header's one value. */
export const REFRESH_COOKIE_MODE = 'cookie';

/** The cookie's name. */
export const REFRESH_COOKIE = 'hk_refresh';
/**
 * Sent only to the public /v1/auth routes, and so only to sign-in and
 * refresh: no other request carries the token.
 */
export const REFRESH_COOKIE_PATH = '/v1/auth';

/**
 * Core's routes whose answer gives a refresh token. With the header, the
 * gateway takes it out of the answer and sets the cookie in its place.
 */
export const ISSUES_REFRESH_TOKEN: readonly string[] = [
  // A completed sign-up signs in (ADR 0133).
  CORE_AUTH_ROUTES.verifyCode,
  CORE_AUTH_ROUTES.signInWithPassword,
  CORE_AUTH_ROUTES.signInWithCode,
  CORE_AUTH_ROUTES.signInWithPasskey,
  CORE_AUTH_ROUTES.finishSignIn,
  CORE_AUTH_ROUTES.refresh,
];

/**
 * Where the session ends: the cookie is cleared after core's 2xx. A refused
 * refresh clears it too.
 */
export const ENDS_REFRESH_COOKIE: readonly string[] = [CORE_ME_ROUTES.signOut];

/**
 * The gateway's answer, 401, to a refresh with the header and no cookie:
 * the person signs in again.
 */
export const REFRESH_COOKIE_MISSING = 'GATEWAY_REFRESH_COOKIE_MISSING';

/** A session's tokens as a web client gets them: no refresh token. */
export const cookieSessionTokens = sessionTokens.omit({ refreshToken: true });
export type CookieSessionTokens = z.infer<typeof cookieSessionTokens>;

/** What a sign-in answers a web client (ADR 0088, ADR 0131). */
export const cookieSignInResult = z.discriminatedUnion('outcome', [
  cookieSessionTokens.extend({ outcome: z.literal('signed_in') }),
  cookieSessionTokens.extend({ outcome: z.literal('setup_required') }),
  z.object({
    outcome: z.literal('second_step'),
    secondStep: z.object({
      token: z.string(),
      expiresAt: z.string(),
      methods: z.array(secondStepMethod),
    }),
  }),
]);
export type CookieSignInResult = z.infer<typeof cookieSignInResult>;

/** What verifying a sign-up code answers a web client (ADR 0133). */
export const cookieCodeVerified = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('next_code'),
    userId: z.uuid(),
    complete: z.literal(false),
    codeSent,
  }),
  cookieSessionTokens.extend({
    outcome: z.literal('signed_in'),
    complete: z.literal(true),
    codeSent: z.null(),
  }),
  cookieSessionTokens.extend({
    outcome: z.literal('setup_required'),
    complete: z.literal(true),
    codeSent: z.null(),
  }),
  z.object({
    outcome: z.literal('verified'),
    userId: z.uuid(),
    complete: z.literal(true),
    codeSent: z.null(),
  }),
]);
export type CookieCodeVerified = z.infer<typeof cookieCodeVerified>;
