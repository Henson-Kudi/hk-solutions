import { CORE_PUBLIC_ROUTES } from './gateway';
import {
  CORE_ME_ROUTES,
  ME_PREFIX,
  changePasswordRequest,
  myBusinesses,
  mySessions,
  passwordCodeRequest,
  sessionsEnded,
} from './me';

const SESSION = '018f2c3a-7b1e-7000-8000-000000000002';
const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)

describe("the routes of a person's own account (ADR 0081)", () => {
  it('are all under /me, which needs a session and no business', () => {
    for (const route of Object.values(CORE_ME_ROUTES)) {
      expect(route.startsWith(`${ME_PREFIX}/`)).toBe(true);
    }
    expect(CORE_PUBLIC_ROUTES).toContainEqual({
      prefix: ME_PREFIX,
      kind: 'account',
    });
  });
});

describe('the requests', () => {
  it('to change a password take the current one, or a code, and the new one', () => {
    for (const body of [
      { currentPassword: PASSWORD, newPassword: PASSWORD },
      { code: '123456', newPassword: PASSWORD },
      { newPassword: PASSWORD },
    ]) {
      expect(changePasswordRequest.parse(body)).toEqual(body);
    }
  });

  it.each([
    ['no new password', { currentPassword: PASSWORD }],
    ['a user to change it for', { newPassword: PASSWORD, userId: SESSION }],
    ['a code that is a token', { code: 'x'.repeat(40), newPassword: PASSWORD }],
  ])('to change a password refuse %s', (_case, body) => {
    expect(changePasswordRequest.safeParse(body).success).toBe(false);
  });

  it('for a password code take a channel, or none', () => {
    expect(passwordCodeRequest.parse({})).toEqual({});
    expect(passwordCodeRequest.parse({ channel: 'email' })).toEqual({
      channel: 'email',
    });
    expect(passwordCodeRequest.safeParse({ channel: 'fax' }).success).toBe(
      false,
    );
  });
});

describe('the answers', () => {
  it('list sessions, with the current one marked', () => {
    const answer = {
      sessions: [
        {
          id: SESSION,
          method: 'otp',
          secondStep: 'authenticator',
          deviceName: null,
          createdAt: '2026-12-11T09:00:00.000Z',
          lastUsedAt: '2026-12-11T09:05:00.000Z',
          current: true,
        },
      ],
    };
    expect(mySessions.parse(answer)).toEqual(answer);
  });

  it('say how many sessions ended', () => {
    expect(sessionsEnded.parse({ ended: 2 })).toEqual({ ended: 2 });
    expect(sessionsEnded.safeParse({ ended: -1 }).success).toBe(false);
  });
});

describe("a person's businesses", () => {
  const entry = {
    businessId: '018f2c3a-7b1e-7000-8000-0000000000a1',
    tenantId: '018f2c3a-7b1e-7000-8000-00000000000a',
    name: 'Ada Boutique',
    country: 'CM',
    currency: 'XAF',
    status: 'SETUP',
    isOwner: true,
    roleKey: 'owner',
  };

  it('show what a business switcher needs', () => {
    expect(myBusinesses.parse({ businesses: [entry] })).toEqual({
      businesses: [entry],
    });
    expect(
      myBusinesses.parse({ businesses: [{ ...entry, roleKey: null }] }),
    ).toBeDefined();
  });

  it.each([
    ['a status that does not exist', { status: 'CLOSED' }],
    ['a country that is not a code', { country: 'Cameroon' }],
    ['a currency that is not a code', { currency: 'FCFA' }],
    ['no owner flag', { isOwner: undefined }],
  ])('refuse %s', (_case, change) => {
    expect(
      myBusinesses.safeParse({ businesses: [{ ...entry, ...change }] }).success,
    ).toBe(false);
  });
});
