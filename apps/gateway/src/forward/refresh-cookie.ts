import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import {
  CORE_AUTH_ROUTES,
  ENDS_REFRESH_COOKIE,
  ISSUES_REFRESH_TOKEN,
  REFRESH_COOKIE,
  REFRESH_COOKIE_HEADER,
  REFRESH_COOKIE_MISSING,
  REFRESH_COOKIE_MODE,
  REFRESH_COOKIE_PATH,
} from '@hk/contracts/core-api';
import { AppError } from '@hk/platform/errors';
import type {
  Exchange,
  ExchangedAnswer,
  ServiceAnswer,
} from '@hk/platform/edge';

/**
 * The web client's refresh token, kept in a cookie no script can read
 * (ADR 0131). Only for a request that asks with the header, and only on
 * core's few routes that give the token, take it, or end the session.
 * Every other answer streams back untouched, as ADR 0070 has it.
 */

/** The most of a client's body the gateway reads to drop it: a refresh has none. */
const DROPPED_BODY_LIMIT = 16 * 1024;

const asksForCookie = (headers: IncomingHttpHeaders): boolean =>
  headers[REFRESH_COOKIE_HEADER] === REFRESH_COOKIE_MODE;

/** The cookie's value, from the request's Cookie header. */
export function refreshTokenOf(
  headers: IncomingHttpHeaders,
): string | undefined {
  for (const pair of (headers.cookie ?? '').split(';')) {
    const at = pair.indexOf('=');
    if (at === -1 || pair.slice(0, at).trim() !== REFRESH_COOKIE) continue;
    const value = pair.slice(at + 1).trim();
    if (value === '') return undefined;
    try {
      return decodeURIComponent(value);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

const ATTRIBUTES = `Path=${REFRESH_COOKIE_PATH}; HttpOnly; Secure; SameSite=Strict`;

/** Sets the cookie until the token's own expiry. */
export function refreshCookie(
  token: string,
  expiresAt: Date,
  now: Date,
): string {
  const seconds = Math.max(
    0,
    Math.floor((expiresAt.getTime() - now.getTime()) / 1000),
  );
  return `${REFRESH_COOKIE}=${encodeURIComponent(token)}; Max-Age=${seconds}; ${ATTRIBUTES}`;
}

/** Clears it. */
export const CLEARED_REFRESH_COOKIE = `${REFRESH_COOKIE}=; Max-Age=0; ${ATTRIBUTES}`;

const succeeded = (status: number): boolean => status >= 200 && status < 300;

/**
 * A token answer with its refresh token moved into the cookie. Anything
 * else (a refusal, a second step to take) goes back as it came.
 */
export function moveTokenToCookie(
  answer: ServiceAnswer,
  now: Date,
): ExchangedAnswer {
  if (!succeeded(answer.status)) return { body: answer.body };
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.body.toString('utf8'));
  } catch {
    return { body: answer.body };
  }
  if (typeof parsed !== 'object' || parsed === null)
    return { body: answer.body };
  const { refreshToken, ...rest } = parsed as Record<string, unknown>;
  const expiresAt = new Date(String(rest['refreshExpiresAt']));
  if (typeof refreshToken !== 'string' || Number.isNaN(expiresAt.getTime()))
    return { body: answer.body };
  return {
    body: Buffer.from(JSON.stringify(rest), 'utf8'),
    setCookie: [refreshCookie(refreshToken, expiresAt, now)],
  };
}

/** Reads the client's body and drops it, so only the gateway's goes on. */
async function dropBody(request: IncomingMessage): Promise<void> {
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > DROPPED_BODY_LIMIT) {
      request.destroy();
      return;
    }
  }
}

/**
 * The exchange for a request to core at `path`, or undefined when the
 * request did not ask for the cookie or the route has nothing to do with
 * it. Throws REFRESH_COOKIE_MISSING (401) for a refresh with no cookie.
 */
export async function refreshCookieExchange(
  path: string,
  request: IncomingMessage,
  now: () => Date = () => new Date(),
): Promise<Exchange | undefined> {
  if (!asksForCookie(request.headers)) return undefined;

  if (path === CORE_AUTH_ROUTES.refresh) {
    const refreshToken = refreshTokenOf(request.headers);
    if (refreshToken === undefined) {
      throw new AppError(
        REFRESH_COOKIE_MISSING,
        401,
        'There is no session to refresh.',
      );
    }
    await dropBody(request);
    return {
      body: Buffer.from(JSON.stringify({ refreshToken }), 'utf8'),
      answer: (answer) =>
        // A refused refresh token is no use: the person signs in again.
        answer.status === 401
          ? { body: answer.body, setCookie: [CLEARED_REFRESH_COOKIE] }
          : moveTokenToCookie(answer, now()),
    };
  }
  if (ISSUES_REFRESH_TOKEN.includes(path)) {
    return { answer: (answer) => moveTokenToCookie(answer, now()) };
  }
  if (ENDS_REFRESH_COOKIE.includes(path)) {
    return {
      answer: (answer) =>
        succeeded(answer.status)
          ? { body: answer.body, setCookie: [CLEARED_REFRESH_COOKIE] }
          : { body: answer.body },
    };
  }
  return undefined;
}
