import type { Transport } from '@hk/client/data-client';
import {
  CORE_AUTH_ROUTES,
  CORE_ME_ROUTES,
  REFRESH_COOKIE_HEADER,
  REFRESH_COOKIE_MODE,
  codeSent,
  cookieCodeVerified,
  cookieSessionTokens,
  cookieSignInResult,
  passkeyCeremony,
  signedUp,
} from '@hk/contracts/core-api';
import type { ZodType } from 'zod';
import type { AuthPort } from './auth-port';

/**
 * The web's AuthPort, over the gateway (ADR 0131): every call asks for the
 * refresh token in the gateway's httpOnly cookie, so no answer this side
 * ever holds one. The auth routes are public: no access token, and no
 * Idempotency-Key, as core's auth writes are exempt (ADR 0079). Signing
 * out is the one that needs the access token, and it clears the cookie;
 * the browser finishes it even if the page goes (ADR 0138).
 *
 * The transport must send cookies to the gateway: the page and the gateway
 * on one site, as the cookie is SameSite=Strict.
 */
export function httpAuthPort(transport: Transport): AuthPort {
  const cookie = { [REFRESH_COOKIE_HEADER]: REFRESH_COOKIE_MODE };

  function post<T>(path: string, body: unknown, schema: ZodType<T>): Promise<T>;
  function post(path: string, body: unknown): Promise<void>;
  function post<T>(path: string, body: unknown, schema?: ZodType<T>) {
    const request = { method: 'POST' as const, path, body, headers: cookie };
    return schema === undefined
      ? transport.send(request)
      : transport.send(request, schema);
  }

  return {
    signUp: (request) => post(CORE_AUTH_ROUTES.signUp, request, signedUp),
    verifyCode: (request) =>
      post(CORE_AUTH_ROUTES.verifyCode, request, cookieCodeVerified),
    resendCode: (request) =>
      post(CORE_AUTH_ROUTES.resendCode, request, codeSent),
    signInWithPassword: (request) =>
      post(CORE_AUTH_ROUTES.signInWithPassword, request, cookieSignInResult),
    requestSignInCode: (request) =>
      post(CORE_AUTH_ROUTES.requestSignInCode, request, codeSent),
    signInWithCode: (request) =>
      post(CORE_AUTH_ROUTES.signInWithCode, request, cookieSignInResult),
    passkeySignInOptions: () =>
      post(CORE_AUTH_ROUTES.passkeySignInOptions, {}, passkeyCeremony),
    signInWithPasskey: (request) =>
      post(CORE_AUTH_ROUTES.signInWithPasskey, request, cookieSignInResult),
    finishSignIn: (request) =>
      post(CORE_AUTH_ROUTES.finishSignIn, request, cookieSessionTokens),
    // The gateway puts the cookie's token in the body on its way to core.
    refresh: () => post(CORE_AUTH_ROUTES.refresh, {}, cookieSessionTokens),
    signOut: (accessToken) =>
      transport.send({
        method: 'POST',
        path: CORE_ME_ROUTES.signOut,
        headers: { ...cookie, authorization: `Bearer ${accessToken}` },
        // The app shows sign-in at once; a page closed or left meanwhile
        // must not leave the session alive at core (ADR 0138).
        keepalive: true,
      }),
    requestPasswordReset: (request) =>
      post(CORE_AUTH_ROUTES.requestPasswordReset, request, codeSent),
    resetPassword: (request) => post(CORE_AUTH_ROUTES.resetPassword, request),
  };
}
