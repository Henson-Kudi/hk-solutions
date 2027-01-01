import { CORE_AUTH_ROUTES } from './identity';
import {
  ISSUES_REFRESH_TOKEN,
  REFRESH_COOKIE_PATH,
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
});
