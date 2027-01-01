import { CORE_AUTH_ROUTES } from './identity';
import { codeVerified } from './identity';
import {
  ISSUES_REFRESH_TOKEN,
  REFRESH_COOKIE_PATH,
  cookieCodeVerified,
  cookieSignInResult,
} from './refresh-cookie';

describe('the web refresh token cookie (ADR 0131)', () => {
  it('is sent to every route that takes or gives the token, and to no route outside /auth', () => {
    expect(REFRESH_COOKIE_PATH).toBe('/v1/auth');
    for (const route of ISSUES_REFRESH_TOKEN) {
      expect(`/v1${route}`.startsWith(`${REFRESH_COOKIE_PATH}/`)).toBe(true);
    }
    expect(ISSUES_REFRESH_TOKEN).toContain(CORE_AUTH_ROUTES.refresh);
  });

  it('gives a web client a session without a refresh token', () => {
    const parsed = cookieSignInResult.parse({
      outcome: 'signed_in',
      userId: '0193a1f0-0000-7000-8000-0000000000a1',
      sessionId: '0193a1f0-0000-7000-8000-0000000000b1',
      accessToken: 'hka_made-up',
      accessExpiresAt: '2027-01-01T00:15:00Z',
      refreshExpiresAt: '2027-01-08T00:00:00Z',
    });
    expect(parsed).not.toHaveProperty('refreshToken');
  });

  it('signs in a completed sign-up, and gives a web client no refresh token (ADR 0133)', () => {
    expect(ISSUES_REFRESH_TOKEN).toContain(CORE_AUTH_ROUTES.verifyCode);
    const session = {
      outcome: 'signed_in',
      userId: '0193a1f0-0000-7000-8000-0000000000a1',
      complete: true,
      codeSent: null,
      sessionId: '0193a1f0-0000-7000-8000-0000000000b1',
      accessToken: 'hka_made-up',
      accessExpiresAt: '2027-01-01T00:15:00Z',
      refreshToken: 'hkr_made-up',
      refreshExpiresAt: '2027-01-08T00:00:00Z',
    };
    expect(codeVerified.parse(session)).toEqual(session);
    expect(cookieCodeVerified.parse(session)).not.toHaveProperty(
      'refreshToken',
    );
    // A completed sign-up is never a session without its tokens.
    expect(
      codeVerified.safeParse({ ...session, accessToken: undefined }).success,
    ).toBe(false);
    expect(
      codeVerified.parse({
        outcome: 'verified',
        userId: session.userId,
        complete: true,
        codeSent: null,
      }),
    ).toMatchObject({ outcome: 'verified' });
  });
});
