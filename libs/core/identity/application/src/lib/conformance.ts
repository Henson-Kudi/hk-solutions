import {
  IDENTITY_ERRORS,
  NO_PASSWORD_ATTEMPTS,
  type Identifier,
  type OtpChallenge,
  type Passkey,
  type PasskeyChallenge,
  type PasswordAttempts,
  type Session,
  type SessionTokenPair,
} from '@hk/core/identity/domain';
import {
  ConformanceFailure,
  expectEqual,
  expectTrue,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import type {
  NewUser,
  OtpRepository,
  PasskeyChallengeRepository,
  PasskeyRepository,
  PasswordAttemptsRepository,
  SessionRepository,
  UserRepository,
} from './ports';

/**
 * What every identity repository must do. Each adapter's test file runs
 * these against itself. Every case starts with empty storage.
 */

/** Runs repository calls as the adapter needs them: in a transaction on PostgreSQL. */
type Within = <T>(action: () => Promise<T>) => Promise<T>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const phone = (n: number): Identifier => ({
  kind: 'phone',
  value: `+2376000000${String(n).padStart(2, '0')}`,
});
const email = (n: number): Identifier => ({
  kind: 'email',
  value: `person${n}@example.com`,
});

const T0 = '2026-11-28T09:00:00.123Z';
const T1 = '2026-11-28T09:05:00.456Z';

const rejectionCode = async (
  action: () => Promise<unknown>,
): Promise<string | undefined> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error)
      ? error.code
      : `not a DomainError: ${String(error)}`;
  }
  return undefined;
};

// ── UserRepository ──────────────────────────────────────────────────────────

export interface UserRepositorySubject {
  users: UserRepository;
  within: Within;
}

type UserCase = ConformanceCase<UserRepositorySubject>;

const newUser = (n: number, overrides: Partial<NewUser> = {}): NewUser => ({
  id: id(n),
  name: `Person ${n}`,
  locale: 'fr',
  identifiers: [phone(n), email(n)],
  passwordHash: null,
  createdAt: T0,
  ...overrides,
});

export const userRepositoryConformance: readonly UserCase[] = [
  {
    name: 'create adds a pending user with nothing verified, the phone first',
    run: async ({ users, within }) => {
      const created = await within(() =>
        // Given email first, to show the order is the repository's doing.
        users.create(newUser(1, { identifiers: [email(1), phone(1)] })),
      );
      const expected = {
        id: id(1),
        name: 'Person 1',
        locale: 'fr',
        status: 'pending',
        identifiers: [
          { ...phone(1), verifiedAt: null },
          { ...email(1), verifiedAt: null },
        ],
        hasPassword: false,
        createdAt: T0,
      };
      expectEqual(created, expected, 'the created user');
      expectEqual(
        await within(() => users.findById(id(1))),
        expected,
        'found by id',
      );
      expectEqual(
        await within(() => users.findByIdentifier(phone(1))),
        expected,
        'found by phone',
      );
      expectEqual(
        await within(() => users.findByIdentifier(email(1))),
        expected,
        'found by email',
      );
    },
  },
  {
    name: 'a user may have a phone only, or an email only',
    run: async ({ users, within }) => {
      const a = await within(() =>
        users.create(newUser(1, { identifiers: [phone(1)] })),
      );
      const b = await within(() =>
        users.create(newUser(2, { identifiers: [email(2)] })),
      );
      expectEqual(
        a.identifiers,
        [{ ...phone(1), verifiedAt: null }],
        'phone only',
      );
      expectEqual(
        b.identifiers,
        [{ ...email(2), verifiedAt: null }],
        'email only',
      );
    },
  },
  {
    name: 'an unknown id or identifier gives null',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1)));
      expectEqual(await within(() => users.findById(id(404))), null, 'by id');
      expectEqual(
        await within(() => users.findByIdentifier(phone(99))),
        null,
        'by phone',
      );
      // The same text as a known phone number, but asked for as an email.
      expectEqual(
        await within(() =>
          users.findByIdentifier({ kind: 'email', value: phone(1).value }),
        ),
        null,
        'a phone value asked for as an email',
      );
    },
  },
  {
    name: 'create refuses an identifier another user holds, verified or not',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1)));
      expectEqual(
        await rejectionCode(() =>
          within(() =>
            users.create(newUser(2, { identifiers: [phone(2), email(1)] })),
          ),
        ),
        IDENTITY_ERRORS.IDENTIFIER_TAKEN,
        'an email already held',
      );
      expectEqual(
        await within(() => users.findById(id(2))),
        null,
        'the refused user was not stored',
      );
      expectEqual(
        await within(() => users.findByIdentifier(phone(2))),
        null,
        'nor was its other identifier',
      );
      expectEqual(
        await rejectionCode(() =>
          within(() => users.create(newUser(3, { identifiers: [phone(1)] }))),
        ),
        IDENTITY_ERRORS.IDENTIFIER_TAKEN,
        'a phone already held',
      );
    },
  },
  {
    name: 'verifying an identifier stamps it and makes a pending user active',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1)));
      const verified = await within(() =>
        users.markIdentifierVerified(id(1), phone(1), T1),
      );
      expectEqual(verified.status, 'active', 'status');
      expectEqual(
        verified.identifiers,
        [
          { ...phone(1), verifiedAt: T1 },
          { ...email(1), verifiedAt: null },
        ],
        'only the phone is verified',
      );
      expectEqual(
        await within(() => users.findById(id(1))),
        verified,
        'the stored user',
      );
    },
  },
  {
    name: 'verifying again keeps the first time',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1)));
      await within(() => users.markIdentifierVerified(id(1), phone(1), T0));
      const again = await within(() =>
        users.markIdentifierVerified(id(1), phone(1), T1),
      );
      expectEqual(again.identifiers[0]?.verifiedAt, T0, 'verifiedAt');
    },
  },
  {
    name: 'verifying an identifier the user does not hold is refused',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1)));
      await within(() => users.create(newUser(2)));
      for (const [what, userId, identifier] of [
        ['another user’s phone', id(1), phone(2)],
        ['an unknown user', id(404), phone(1)],
      ] as const) {
        expectEqual(
          await rejectionCode(() =>
            within(() => users.markIdentifierVerified(userId, identifier, T1)),
          ),
          IDENTITY_ERRORS.USER_NOT_FOUND,
          what,
        );
      }
      const other = await within(() => users.findById(id(2)));
      expectEqual(
        other?.identifiers[0]?.verifiedAt,
        null,
        'user 2 is untouched',
      );
    },
  },
  {
    name: 'an unverified identifier can be released, and then taken by another user',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1)));
      await within(() => users.markIdentifierVerified(id(1), phone(1), T1));
      await within(() => users.releaseUnverifiedIdentifier(id(1), email(1)));
      const after = await within(() => users.findById(id(1)));
      expectEqual(
        after?.identifiers,
        [{ ...phone(1), verifiedAt: T1 }],
        'the email is gone, the phone stays',
      );
      const taker = await within(() =>
        users.create(newUser(2, { identifiers: [email(1)] })),
      );
      expectEqual(
        taker.identifiers[0]?.value,
        email(1).value,
        'taken by user 2',
      );
    },
  },
  {
    name: 'a verified identifier cannot be released',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1)));
      await within(() => users.markIdentifierVerified(id(1), phone(1), T1));
      await within(() => users.releaseUnverifiedIdentifier(id(1), phone(1)));
      await within(() => users.releaseUnverifiedIdentifier(id(404), phone(1)));
      const after = await within(() => users.findByIdentifier(phone(1)));
      expectEqual(after?.id, id(1), 'still held by user 1');
    },
  },
  {
    name: 'putting a phone number or email replaces the one of its kind, verified, and frees the old one (ADR 0092)',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1)));
      await within(() => users.markIdentifierVerified(id(1), phone(1), T0));
      await within(() => users.putIdentifier(id(1), phone(3), T1));
      const after = await within(() => users.findById(id(1)));
      expectEqual(
        after?.identifiers,
        [
          { ...phone(3), verifiedAt: T1 },
          { ...email(1), verifiedAt: null },
        ],
        'the new phone, verified; the email untouched',
      );
      expectEqual(
        await within(() => users.findByIdentifier(phone(1))),
        null,
        'the old phone is held by nobody',
      );
      expectEqual(
        (await within(() => users.findByIdentifier(phone(3))))?.id,
        id(1),
        'the new one is found',
      );
    },
  },
  {
    name: 'putting one of a kind the user lacks adds it, verified',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1, { identifiers: [phone(1)] })));
      await within(() => users.markIdentifierVerified(id(1), phone(1), T0));
      await within(() => users.putIdentifier(id(1), email(1), T1));
      expectEqual(
        (await within(() => users.findById(id(1))))?.identifiers,
        [
          { ...phone(1), verifiedAt: T0 },
          { ...email(1), verifiedAt: T1 },
        ],
        'both, the phone first',
      );
    },
  },
  {
    name: 'putting one another user holds is refused, and changes nothing',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1)));
      await within(() => users.create(newUser(2)));
      expectEqual(
        await rejectionCode(() =>
          within(() => users.putIdentifier(id(1), phone(2), T1)),
        ),
        IDENTITY_ERRORS.IDENTIFIER_TAKEN,
        'taken',
      );
      expectEqual(
        (await within(() => users.findById(id(1))))?.identifiers.map(
          (item) => item.value,
        ),
        [phone(1).value, email(1).value],
        'user 1 unchanged',
      );
      expectEqual(
        await rejectionCode(() =>
          within(() => users.putIdentifier(id(404), phone(9), T1)),
        ),
        IDENTITY_ERRORS.USER_NOT_FOUND,
        'an unknown user',
      );
    },
  },
  {
    name: 'putting the one the user already holds verifies it',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1)));
      await within(() => users.putIdentifier(id(1), email(1), T1));
      expectEqual(
        (await within(() => users.findById(id(1))))?.identifiers[1],
        { ...email(1), verifiedAt: T1 },
        'verified',
      );
    },
  },
  {
    name: 'a phone number or email can be removed by its kind, and is then free',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1)));
      await within(() => users.removeIdentifier(id(1), 'email'));
      await within(() => users.removeIdentifier(id(404), 'email'));
      expectEqual(
        (await within(() => users.findById(id(1))))?.identifiers.map(
          (item) => item.kind,
        ),
        ['phone'],
        'the phone stays',
      );
      const taker = await within(() =>
        users.create(newUser(2, { identifiers: [email(1)] })),
      );
      expectEqual(taker.id, id(2), 'the email is free');
    },
  },
  {
    name: 'a pending user can be discarded, freeing its identifiers',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1)));
      await within(() => users.discardPending(id(1)));
      expectEqual(await within(() => users.findById(id(1))), null, 'gone');
      const again = await within(() =>
        users.create(
          newUser(2, {
            identifiers: [phone(1), email(1)],
          }),
        ),
      );
      expectEqual(again.id, id(2), 'the identifiers are free again');
    },
  },
  {
    name: 'a user that is not pending cannot be discarded',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1)));
      await within(() => users.markIdentifierVerified(id(1), phone(1), T1));
      await within(() => users.discardPending(id(1)));
      await within(() => users.discardPending(id(404)));
      const still = await within(() => users.findById(id(1)));
      expectEqual(still?.status, 'active', 'the active user is still there');
    },
  },
  {
    name: 'the password hash is kept apart from the user, and can be replaced',
    run: async ({ users, within }) => {
      await within(() => users.create(newUser(1)));
      await within(() =>
        users.create(newUser(2, { passwordHash: 'hash-one' })),
      );
      expectEqual(
        await within(() => users.passwordHashOf(id(1))),
        null,
        'no password set',
      );
      expectEqual(
        await within(() => users.passwordHashOf(id(404))),
        null,
        'an unknown user',
      );
      const withPassword = await within(() => users.findById(id(2)));
      expectEqual(withPassword?.hasPassword, true, 'hasPassword');
      expectEqual(
        await within(() => users.passwordHashOf(id(2))),
        'hash-one',
        'the stored hash',
      );
      expectTrue(
        !JSON.stringify(withPassword).includes('hash-one'),
        'the user object does not carry the hash',
      );

      await within(() => users.setPasswordHash(id(1), 'hash-two', T1));
      expectEqual(
        await within(() => users.passwordHashOf(id(1))),
        'hash-two',
        'after setting',
      );
      const now = await within(() => users.findById(id(1)));
      expectEqual(now?.hasPassword, true, 'hasPassword after setting');
    },
  },
];

// ── OtpRepository ───────────────────────────────────────────────────────────

export interface OtpRepositorySubject {
  otps: OtpRepository;
  within: Within;
}

type OtpCase = ConformanceCase<OtpRepositorySubject>;

const challenge = (
  n: number,
  overrides: Partial<OtpChallenge> = {},
): OtpChallenge => ({
  id: id(0x1000 + n),
  userId: id(1),
  identifier: phone(1),
  purpose: 'verify_identifier',
  channel: 'sms',
  codeHash: `hash-${n}`,
  createdAt: new Date(Date.parse(T0) + n * 60_000).toISOString(),
  expiresAt: new Date(Date.parse(T0) + (n + 10) * 60_000).toISOString(),
  attempts: 0,
  consumedAt: null,
  ...overrides,
});

export const otpRepositoryConformance: readonly OtpCase[] = [
  {
    name: 'a code that was stored is found again, exactly',
    run: async ({ otps, within }) => {
      const stored = challenge(1, {
        identifier: email(3),
        purpose: 'password_reset',
        channel: 'email',
      });
      await within(() => otps.create(stored));
      expectEqual(
        await within(() => otps.findLive(email(3), 'password_reset')),
        stored,
        'the code read back',
      );
    },
  },
  {
    name: 'nothing is found for another identifier or another purpose',
    run: async ({ otps, within }) => {
      await within(() => otps.create(challenge(1)));
      expectEqual(
        await within(() => otps.findLive(phone(2), 'verify_identifier')),
        null,
        'another phone',
      );
      expectEqual(
        await within(() => otps.findLive(phone(1), 'login')),
        null,
        'another purpose',
      );
      expectEqual(
        await within(() =>
          otps.findLive(
            { kind: 'email', value: phone(1).value },
            'verify_identifier',
          ),
        ),
        null,
        'the same text as another kind',
      );
    },
  },
  {
    name: 'the newest live code is the one found',
    run: async ({ otps, within }) => {
      await within(() => otps.create(challenge(1)));
      await within(() => otps.create(challenge(3)));
      await within(() => otps.create(challenge(2)));
      const found = await within(() =>
        otps.findLive(phone(1), 'verify_identifier'),
      );
      expectEqual(found?.id, challenge(3).id, 'the newest');
    },
  },
  {
    name: 'a code past its time is still found: judging time is not the store’s job',
    run: async ({ otps, within }) => {
      const old = challenge(1, {
        createdAt: '2020-01-01T00:00:00.000Z',
        expiresAt: '2020-01-01T00:10:00.000Z',
      });
      await within(() => otps.create(old));
      const found = await within(() =>
        otps.findLive(phone(1), 'verify_identifier'),
      );
      expectEqual(found?.id, old.id, 'the expired code');
    },
  },
  {
    name: 'each wrong attempt is counted',
    run: async ({ otps, within }) => {
      await within(() => otps.create(challenge(1)));
      await within(() => otps.recordAttempt(challenge(1).id));
      await within(() => otps.recordAttempt(challenge(1).id));
      const found = await within(() =>
        otps.findLive(phone(1), 'verify_identifier'),
      );
      expectEqual(found?.attempts, 2, 'attempts');
    },
  },
  {
    name: 'a consumed code is no longer live, and the one before it shows',
    run: async ({ otps, within }) => {
      await within(() => otps.create(challenge(1)));
      await within(() => otps.create(challenge(2)));
      await within(() => otps.consume(challenge(2).id, T1));
      const found = await within(() =>
        otps.findLive(phone(1), 'verify_identifier'),
      );
      expectEqual(found?.id, challenge(1).id, 'the earlier live code');
      await within(() => otps.consume(challenge(1).id, T1));
      expectEqual(
        await within(() => otps.findLive(phone(1), 'verify_identifier')),
        null,
        'nothing live is left',
      );
      // Consuming again, or something unknown, is not an error.
      await within(() => otps.consume(challenge(1).id, T1));
      await within(() => otps.consume(id(404), T1));
    },
  },
  {
    name: 'a discarded code is gone: not live, and not counted as sent',
    run: async ({ otps, within }) => {
      await within(() => otps.create(challenge(1)));
      await within(() => otps.create(challenge(2)));
      await within(() => otps.discard(challenge(2).id));
      await within(() => otps.discard(id(404)));
      const found = await within(() =>
        otps.findLive(phone(1), 'verify_identifier'),
      );
      expectEqual(found?.id, challenge(1).id, 'the other code is still live');
      expectEqual(
        await within(() =>
          otps.sentTimes(
            phone(1),
            'verify_identifier',
            '2000-01-01T00:00:00.000Z',
          ),
        ),
        [challenge(1).createdAt],
        'only the other code counts as sent',
      );
    },
  },
  {
    name: 'consumeAll kills every live code of one identifier and purpose, and no other',
    run: async ({ otps, within }) => {
      const otherPurpose = challenge(3, { purpose: 'login' });
      const otherPhone = challenge(4, { identifier: phone(2) });
      await within(() => otps.create(challenge(1)));
      await within(() => otps.create(challenge(2)));
      await within(() => otps.create(otherPurpose));
      await within(() => otps.create(otherPhone));

      await within(() => otps.consumeAll(phone(1), 'verify_identifier', T1));

      expectEqual(
        await within(() => otps.findLive(phone(1), 'verify_identifier')),
        null,
        'the targeted codes are dead',
      );
      const login = await within(() => otps.findLive(phone(1), 'login'));
      expectEqual(login?.id, otherPurpose.id, 'another purpose is untouched');
      const other = await within(() =>
        otps.findLive(phone(2), 'verify_identifier'),
      );
      expectEqual(other?.id, otherPhone.id, 'another phone is untouched');
    },
  },
  {
    name: 'sent times count every code since a moment, used or not',
    run: async ({ otps, within }) => {
      await within(() => otps.create(challenge(1)));
      await within(() => otps.create(challenge(2)));
      await within(() => otps.create(challenge(5)));
      await within(() => otps.create(challenge(3, { purpose: 'login' })));
      await within(() => otps.create(challenge(4, { identifier: phone(2) })));
      await within(() => otps.consume(challenge(2).id, T1));

      const all = await within(() =>
        otps.sentTimes(
          phone(1),
          'verify_identifier',
          '2000-01-01T00:00:00.000Z',
        ),
      );
      expectEqual(
        [...all].sort(),
        [challenge(1), challenge(2), challenge(5)].map((c) => c.createdAt),
        'all three, the consumed one included',
      );
      const recent = await within(() =>
        otps.sentTimes(phone(1), 'verify_identifier', challenge(2).createdAt),
      );
      expectEqual(
        [...recent].sort(),
        [challenge(2), challenge(5)].map((c) => c.createdAt),
        'from a moment on, that moment included',
      );
      if (all.some((time) => typeof time !== 'string')) {
        throw new ConformanceFailure('sent times must be ISO strings');
      }
    },
  },
];

// ── SessionRepository ───────────────────────────────────────────────────────

export interface SessionRepositorySubject {
  sessions: SessionRepository;
  within: Within;
  /**
   * Makes sure a user with this id exists, for adapters whose storage ties
   * a session to its user. Others do nothing.
   */
  ensureUser: (userId: string) => Promise<void>;
}

type SessionCase = ConformanceCase<SessionRepositorySubject>;

const USER_A = id(0xa1);
const USER_B = id(0xa2);

const minutes = (n: number): string =>
  new Date(Date.parse(T0) + n * 60_000).toISOString();

const sessionOf = (n: number, overrides: Partial<Session> = {}): Session => ({
  id: id(0x2000 + n),
  userId: USER_A,
  method: 'password',
  secondStep: null,
  deviceName: `Device ${n}`,
  createdAt: minutes(n),
  lastUsedAt: minutes(n),
  revokedAt: null,
  revokeReason: null,
  ...overrides,
});

const pairOf = (
  n: number,
  session: Session,
  overrides: Partial<SessionTokenPair> = {},
): SessionTokenPair => ({
  id: id(0x3000 + n),
  sessionId: session.id,
  parentId: null,
  accessHash: `access-hash-${n}`,
  refreshHash: `refresh-hash-${n}`,
  issuedAt: minutes(n),
  accessExpiresAt: minutes(n + 15),
  refreshExpiresAt: minutes(n + 43_200),
  rotatedAt: null,
  ...overrides,
});

/** Stores a session with its first pair, creating its user when needed. */
const store = async (
  { sessions, within, ensureUser }: SessionRepositorySubject,
  session: Session,
  pair: SessionTokenPair,
): Promise<void> => {
  await ensureUser(session.userId);
  await within(() => sessions.create(session, pair));
};

export const sessionRepositoryConformance: readonly SessionCase[] = [
  {
    name: 'a stored session is found by its id and by either token hash, exactly',
    run: async (subject) => {
      const { sessions, within } = subject;
      const session = sessionOf(1, { method: 'otp', deviceName: null });
      const pair = pairOf(1, session);
      await store(subject, session, pair);
      expectEqual(
        await within(() => sessions.findById(session.id)),
        session,
        'by id',
      );
      const byRefresh = await within(() =>
        sessions.findByRefreshHash(pair.refreshHash),
      );
      expectEqual(byRefresh?.session, session, 'by refresh hash: the session');
      expectEqual(byRefresh?.pair, pair, 'by refresh hash: the pair');
      const byAccess = await within(() =>
        sessions.findByAccessHash(pair.accessHash),
      );
      expectEqual(byAccess?.session, session, 'by access hash: the session');
      expectEqual(byAccess?.pair, pair, 'by access hash: the pair');
    },
  },
  {
    name: 'a session keeps the second step its sign-in finished with',
    run: async (subject) => {
      const { sessions, within } = subject;
      const app = sessionOf(1, { secondStep: 'authenticator' });
      const backup = sessionOf(2, { method: 'otp', secondStep: 'backup_code' });
      await store(subject, app, pairOf(1, app));
      await store(subject, backup, pairOf(2, backup));
      expectEqual(
        await within(() => sessions.findById(app.id)),
        app,
        'with the app',
      );
      expectEqual(
        await within(() => sessions.findById(backup.id)),
        backup,
        'with a backup code',
      );
      expectEqual(
        await within(() => sessions.listLiveForUser(USER_A, minutes(3))),
        [backup, app],
        'in the list of live sessions',
      );
    },
  },
  {
    name: 'an unknown id or hash gives null, and the two kinds of hash are not mixed',
    run: async (subject) => {
      const { sessions, within } = subject;
      const session = sessionOf(1);
      const pair = pairOf(1, session);
      await store(subject, session, pair);
      expectEqual(await within(() => sessions.findById(id(404))), null, 'id');
      expectEqual(
        await within(() => sessions.findByRefreshHash('nothing')),
        null,
        'unknown refresh hash',
      );
      expectEqual(
        await within(() => sessions.findByAccessHash('nothing')),
        null,
        'unknown access hash',
      );
      expectEqual(
        await within(() => sessions.findByRefreshHash(pair.accessHash)),
        null,
        'an access hash asked for as a refresh hash',
      );
      expectEqual(
        await within(() => sessions.findByAccessHash(pair.refreshHash)),
        null,
        'a refresh hash asked for as an access hash',
      );
    },
  },
  {
    name: 'a pair added later is found, and is the successor of the one it replaced',
    run: async (subject) => {
      const { sessions, within } = subject;
      const session = sessionOf(1);
      const first = pairOf(1, session);
      const second = pairOf(2, session, { parentId: first.id });
      await store(subject, session, first);
      expectEqual(
        await within(() => sessions.findSuccessor(first.id)),
        null,
        'no successor yet',
      );
      await within(() => sessions.addPair(second));
      expectEqual(
        await within(() => sessions.findSuccessor(first.id)),
        second,
        'the successor',
      );
      const found = await within(() =>
        sessions.findByRefreshHash(second.refreshHash),
      );
      expectEqual(found?.pair, second, 'the added pair');
      expectEqual(found?.session, session, 'the added pair’s session');
      expectEqual(
        await within(() => sessions.findSuccessor(second.id)),
        null,
        'the newest pair has no successor',
      );
    },
  },
  {
    name: 'of two pairs that replaced the same one, the newer is the successor',
    run: async (subject) => {
      const { sessions, within } = subject;
      const session = sessionOf(1);
      const first = pairOf(1, session);
      await store(subject, session, first);
      await within(() =>
        sessions.addPair(pairOf(2, session, { parentId: first.id })),
      );
      await within(() =>
        sessions.addPair(pairOf(3, session, { parentId: first.id })),
      );
      const successor = await within(() => sessions.findSuccessor(first.id));
      expectEqual(successor?.id, pairOf(3, session).id, 'the newer one');
    },
  },
  {
    name: 'retiring a pair stamps it, and keeps the first time when done again',
    run: async (subject) => {
      const { sessions, within } = subject;
      const session = sessionOf(1);
      const pair = pairOf(1, session);
      await store(subject, session, pair);
      await within(() => sessions.retirePair(pair.id, T1));
      await within(() => sessions.retirePair(pair.id, minutes(99)));
      await within(() => sessions.retirePair(id(404), T1));
      const found = await within(() =>
        sessions.findByRefreshHash(pair.refreshHash),
      );
      expectEqual(found?.pair.rotatedAt, T1, 'rotatedAt');
    },
  },
  {
    name: 'touching a session moves its last-used time only',
    run: async (subject) => {
      const { sessions, within } = subject;
      const session = sessionOf(1);
      await store(subject, session, pairOf(1, session));
      await within(() => sessions.touch(session.id, T1));
      await within(() => sessions.touch(id(404), T1));
      expectEqual(
        await within(() => sessions.findById(session.id)),
        { ...session, lastUsedAt: T1 },
        'the session',
      );
    },
  },
  {
    name: 'a session is revoked once: the first time and reason are kept',
    run: async (subject) => {
      const { sessions, within } = subject;
      const session = sessionOf(1);
      await store(subject, session, pairOf(1, session));
      expectEqual(
        await within(() => sessions.revoke(session.id, T1, 'reuse_detected')),
        true,
        'the first revoke',
      );
      expectEqual(
        await within(() =>
          sessions.revoke(session.id, minutes(99), 'signed_out'),
        ),
        false,
        'the second revoke',
      );
      expectEqual(
        await within(() => sessions.revoke(id(404), T1, 'signed_out')),
        false,
        'an unknown session',
      );
      expectEqual(
        await within(() => sessions.findById(session.id)),
        { ...session, revokedAt: T1, revokeReason: 'reuse_detected' },
        'the session',
      );
    },
  },
  {
    name: 'revoking all of a user’s sessions spares the excepted one and other users',
    run: async (subject) => {
      const { sessions, within } = subject;
      const mine = [sessionOf(1), sessionOf(2), sessionOf(3), sessionOf(4)];
      const theirs = sessionOf(5, { userId: USER_B });
      for (const [index, session] of [...mine, theirs].entries()) {
        await store(subject, session, pairOf(index + 1, session));
      }
      // One is over already and must not be counted or re-stamped.
      await within(() =>
        sessions.revoke(sessionOf(4).id, minutes(50), 'signed_out'),
      );

      const ended = await within(() =>
        sessions.revokeAllForUser(
          USER_A,
          T1,
          'password_changed',
          sessionOf(2).id,
        ),
      );
      expectEqual(ended, 2, 'how many were ended');

      const after = async (session: Session) => {
        const found = await within(() => sessions.findById(session.id));
        return [found?.revokedAt ?? null, found?.revokeReason ?? null];
      };
      expectEqual(await after(sessionOf(1)), [T1, 'password_changed'], 'first');
      expectEqual(await after(sessionOf(2)), [null, null], 'the excepted one');
      expectEqual(await after(sessionOf(3)), [T1, 'password_changed'], 'third');
      expectEqual(
        await after(sessionOf(4)),
        [minutes(50), 'signed_out'],
        'the one already over',
      );
      expectEqual(await after(theirs), [null, null], 'another user’s');

      expectEqual(
        await within(() =>
          sessions.revokeAllForUser(USER_A, T1, 'signed_out_everywhere'),
        ),
        1,
        'with no exception, the last one goes too',
      );
      expectEqual(
        await within(() =>
          sessions.revokeAllForUser(id(404), T1, 'signed_out_everywhere'),
        ),
        0,
        'a user with no sessions',
      );
    },
  },
  {
    name: 'live sessions are the usable ones of that user, most recently used first',
    run: async (subject) => {
      const { sessions, within } = subject;
      const older = sessionOf(1);
      const newer = sessionOf(2);
      const revoked = sessionOf(3);
      const expired = sessionOf(4);
      const rotatedOnly = sessionOf(5);
      const theirs = sessionOf(6, { userId: USER_B });
      await store(subject, older, pairOf(1, older));
      await store(subject, newer, pairOf(2, newer));
      await store(subject, revoked, pairOf(3, revoked));
      await store(
        subject,
        expired,
        pairOf(4, expired, { refreshExpiresAt: minutes(60) }),
      );
      // Its only pair was killed and never replaced: nothing can use it.
      await store(subject, rotatedOnly, pairOf(5, rotatedOnly));
      await store(subject, theirs, pairOf(6, theirs));
      await within(() => sessions.revoke(revoked.id, T1, 'signed_out'));
      await within(() =>
        sessions.retirePair(pairOf(5, rotatedOnly).id, minutes(30)),
      );

      const at = minutes(120);
      const listed = await within(() => sessions.listLiveForUser(USER_A, at));
      expectEqual(
        listed.map((session) => session.id),
        [newer.id, older.id],
        'the live sessions, newest use first',
      );
      expectEqual(listed[0], newer, 'a listed session is the whole session');

      // Using the older one moves it to the front.
      await within(() => sessions.touch(older.id, minutes(100)));
      const again = await within(() => sessions.listLiveForUser(USER_A, at));
      expectEqual(
        again.map((session) => session.id),
        [older.id, newer.id],
        'after the older one is used',
      );

      // A refresh token is dead AT its expiry instant.
      const edge = await within(() =>
        sessions.listLiveForUser(USER_A, minutes(60)),
      );
      expectTrue(
        !edge.some((session) => session.id === expired.id),
        'a session whose refresh token expires now is not live',
      );
      const before = await within(() =>
        sessions.listLiveForUser(USER_A, minutes(59)),
      );
      expectTrue(
        before.some((session) => session.id === expired.id),
        'a minute earlier it still is',
      );
      expectEqual(
        await within(() => sessions.listLiveForUser(id(404), at)),
        [],
        'a user with no sessions',
      );
    },
  },
];

// ── PasswordAttemptsRepository ──────────────────────────────────────────────

export interface PasswordAttemptsSubject {
  passwordAttempts: PasswordAttemptsRepository;
  within: Within;
  /** As for sessions: makes sure the user exists where storage needs it. */
  ensureUser: (userId: string) => Promise<void>;
}

type AttemptsCase = ConformanceCase<PasswordAttemptsSubject>;

const counted: PasswordAttempts = {
  count: 3,
  lastAttemptAt: T0,
  lockedUntil: null,
};
const locked: PasswordAttempts = {
  count: 10,
  lastAttemptAt: T1,
  lockedUntil: minutes(65),
};

export const passwordAttemptsConformance: readonly AttemptsCase[] = [
  {
    name: 'a user with no count reads as no attempts',
    run: async ({ passwordAttempts, within, ensureUser }) => {
      await ensureUser(USER_A);
      expectEqual(
        await within(() => passwordAttempts.read(USER_A)),
        NO_PASSWORD_ATTEMPTS,
        'a known user',
      );
      expectEqual(
        await within(() => passwordAttempts.read(id(404))),
        NO_PASSWORD_ATTEMPTS,
        'an unknown user',
      );
    },
  },
  {
    name: 'a saved count is read back exactly, and saving again replaces it',
    run: async ({ passwordAttempts, within, ensureUser }) => {
      await ensureUser(USER_A);
      await within(() => passwordAttempts.save(USER_A, counted));
      expectEqual(
        await within(() => passwordAttempts.read(USER_A)),
        counted,
        'the first save',
      );
      await within(() => passwordAttempts.save(USER_A, locked));
      expectEqual(
        await within(() => passwordAttempts.read(USER_A)),
        locked,
        'the second save',
      );
    },
  },
  {
    name: 'a count can be read and saved in one unit of work',
    run: async ({ passwordAttempts, within, ensureUser }) => {
      await ensureUser(USER_A);
      await within(async () => {
        const before = await passwordAttempts.read(USER_A);
        await passwordAttempts.save(USER_A, {
          ...counted,
          count: before.count + 1,
        });
        const during = await passwordAttempts.read(USER_A);
        await passwordAttempts.save(USER_A, {
          ...counted,
          count: during.count + 1,
        });
      });
      const after = await within(() => passwordAttempts.read(USER_A));
      expectEqual(after.count, 2, 'the count');
    },
  },
  {
    name: 'clearing forgets one user’s count and no other',
    run: async ({ passwordAttempts, within, ensureUser }) => {
      await ensureUser(USER_A);
      await ensureUser(USER_B);
      await within(() => passwordAttempts.save(USER_A, locked));
      await within(() => passwordAttempts.save(USER_B, counted));
      await within(() => passwordAttempts.clear(USER_A));
      await within(() => passwordAttempts.clear(id(404)));
      expectEqual(
        await within(() => passwordAttempts.read(USER_A)),
        NO_PASSWORD_ATTEMPTS,
        'the cleared user',
      );
      expectEqual(
        await within(() => passwordAttempts.read(USER_B)),
        counted,
        'the other user',
      );
    },
  },
];

// ── PasskeyRepository ───────────────────────────────────────────────────────

export interface PasskeyRepositorySubject {
  passkeys: PasskeyRepository;
  within: Within;
  /** As for sessions: makes sure the user exists where storage needs it. */
  ensureUser: (userId: string) => Promise<void>;
}

type PasskeyCase = ConformanceCase<PasskeyRepositorySubject>;

const passkeyOf = (n: number, overrides: Partial<Passkey> = {}): Passkey => ({
  id: id(0x4000 + n),
  userId: USER_A,
  credentialId: `credential-${n}`,
  publicKey: `cHVibGljLWtleS0${n}`,
  signCount: 0,
  transports: ['internal', 'hybrid'],
  multiDevice: true,
  backedUp: true,
  name: `Passkey ${n}`,
  createdAt: minutes(n),
  lastUsedAt: null,
  ...overrides,
});

const keep = async (
  { passkeys, within, ensureUser }: PasskeyRepositorySubject,
  passkey: Passkey,
): Promise<void> => {
  await ensureUser(passkey.userId);
  await within(() => passkeys.create(passkey));
};

export const passkeyRepositoryConformance: readonly PasskeyCase[] = [
  {
    name: 'a stored passkey is found by its credential id, exactly',
    run: async (subject) => {
      const { passkeys, within } = subject;
      const stored = passkeyOf(1, {
        signCount: 7,
        transports: [],
        multiDevice: false,
        backedUp: false,
        lastUsedAt: T1,
      });
      await keep(subject, stored);
      expectEqual(
        await within(() => passkeys.findByCredentialId(stored.credentialId)),
        stored,
        'the passkey read back',
      );
      expectEqual(
        await within(() => passkeys.findByCredentialId('unknown')),
        null,
        'an unknown credential id',
      );
    },
  },
  {
    name: 'a credential id can be stored once, whoever the user',
    run: async (subject) => {
      const { passkeys, within, ensureUser } = subject;
      await keep(subject, passkeyOf(1));
      await ensureUser(USER_B);
      for (const [what, duplicate] of [
        ['the same user', passkeyOf(2, { credentialId: 'credential-1' })],
        [
          'another user',
          passkeyOf(3, { credentialId: 'credential-1', userId: USER_B }),
        ],
      ] as const) {
        expectEqual(
          await rejectionCode(() => within(() => passkeys.create(duplicate))),
          IDENTITY_ERRORS.PASSKEY_ALREADY_REGISTERED,
          what,
        );
      }
      const holder = await within(() =>
        passkeys.findByCredentialId('credential-1'),
      );
      expectEqual(holder?.id, passkeyOf(1).id, 'the first one is untouched');
    },
  },
  {
    name: 'a user’s passkeys are listed oldest first, and nobody else’s',
    run: async (subject) => {
      const { passkeys, within } = subject;
      await keep(subject, passkeyOf(3));
      await keep(subject, passkeyOf(1));
      await keep(subject, passkeyOf(2));
      await keep(subject, passkeyOf(4, { userId: USER_B }));
      const listed = await within(() => passkeys.listForUser(USER_A));
      expectEqual(
        listed.map((passkey) => passkey.id),
        [passkeyOf(1).id, passkeyOf(2).id, passkeyOf(3).id],
        'the order',
      );
      expectEqual(listed[0], passkeyOf(1), 'a listed passkey is whole');
      expectEqual(
        await within(() => passkeys.listForUser(id(404))),
        [],
        'a user with none',
      );
    },
  },
  {
    name: 'a use is recorded: the count, the backup state and the time',
    run: async (subject) => {
      const { passkeys, within } = subject;
      await keep(subject, passkeyOf(1));
      await keep(subject, passkeyOf(2));
      await within(() =>
        passkeys.recordUse(passkeyOf(1).id, {
          signCount: 12,
          backedUp: false,
          at: T1,
        }),
      );
      await within(() =>
        passkeys.recordUse(id(404), { signCount: 1, backedUp: true, at: T1 }),
      );
      expectEqual(
        await within(() => passkeys.findByCredentialId('credential-1')),
        { ...passkeyOf(1), signCount: 12, backedUp: false, lastUsedAt: T1 },
        'the used passkey',
      );
      expectEqual(
        await within(() => passkeys.findByCredentialId('credential-2')),
        passkeyOf(2),
        'another passkey is untouched',
      );
    },
  },
  {
    name: 'a passkey is renamed by its owner only',
    run: async (subject) => {
      const { passkeys, within, ensureUser } = subject;
      await keep(subject, passkeyOf(1));
      await ensureUser(USER_B);
      expectEqual(
        await within(() => passkeys.rename(USER_B, passkeyOf(1).id, 'Stolen')),
        false,
        'by another user',
      );
      expectEqual(
        await within(() => passkeys.rename(USER_A, id(404), 'Nothing')),
        false,
        'an unknown passkey',
      );
      expectEqual(
        await within(() =>
          passkeys.rename(USER_A, passkeyOf(1).id, 'Work key'),
        ),
        true,
        'by its owner',
      );
      const after = await within(() =>
        passkeys.findByCredentialId('credential-1'),
      );
      expectEqual(after, { ...passkeyOf(1), name: 'Work key' }, 'the passkey');
    },
  },
  {
    name: 'a passkey is removed by its owner only, and its credential id is free again',
    run: async (subject) => {
      const { passkeys, within, ensureUser } = subject;
      await keep(subject, passkeyOf(1));
      await keep(subject, passkeyOf(2));
      await ensureUser(USER_B);
      expectEqual(
        await within(() => passkeys.remove(USER_B, passkeyOf(1).id)),
        false,
        'by another user',
      );
      expectEqual(
        await within(() => passkeys.remove(USER_A, passkeyOf(1).id)),
        true,
        'by its owner',
      );
      expectEqual(
        await within(() => passkeys.remove(USER_A, passkeyOf(1).id)),
        false,
        'a second time',
      );
      const left = await within(() => passkeys.listForUser(USER_A));
      expectEqual(
        left.map((passkey) => passkey.id),
        [passkeyOf(2).id],
        'what is left',
      );
      await within(() =>
        passkeys.create(passkeyOf(3, { credentialId: 'credential-1' })),
      );
      const again = await within(() =>
        passkeys.findByCredentialId('credential-1'),
      );
      expectEqual(again?.id, passkeyOf(3).id, 'registered again');
    },
  },
];

// ── PasskeyChallengeRepository ──────────────────────────────────────────────

export interface PasskeyChallengeSubject {
  passkeyChallenges: PasskeyChallengeRepository;
  within: Within;
}

type ChallengeCase = ConformanceCase<PasskeyChallengeSubject>;

const challengeOf = (
  n: number,
  overrides: Partial<PasskeyChallenge> = {},
): PasskeyChallenge => ({
  id: id(0x5000 + n),
  ceremony: 'authentication',
  userId: null,
  challenge: `Y2hhbGxlbmdlLQ${n}`,
  createdAt: minutes(n),
  expiresAt: minutes(n + 5),
  ...overrides,
});

export const passkeyChallengeConformance: readonly ChallengeCase[] = [
  {
    name: 'a stored challenge is taken back exactly, with or without a user',
    run: async ({ passkeyChallenges, within }) => {
      const anonymous = challengeOf(1);
      // The user of a challenge is not checked against stored users: the
      // use case does that, and a challenge lives five minutes.
      const owned = challengeOf(2, {
        ceremony: 'registration',
        userId: USER_A,
      });
      await within(() => passkeyChallenges.create(anonymous));
      await within(() => passkeyChallenges.create(owned));
      expectEqual(
        await within(() => passkeyChallenges.take(anonymous.id)),
        anonymous,
        'the sign-in challenge',
      );
      expectEqual(
        await within(() => passkeyChallenges.take(owned.id)),
        owned,
        'the registration challenge',
      );
    },
  },
  {
    name: 'a challenge can be taken once',
    run: async ({ passkeyChallenges, within }) => {
      await within(() => passkeyChallenges.create(challengeOf(1)));
      await within(() => passkeyChallenges.create(challengeOf(2)));
      const first = await within(() =>
        passkeyChallenges.take(challengeOf(1).id),
      );
      expectEqual(first?.id, challengeOf(1).id, 'the first take');
      expectEqual(
        await within(() => passkeyChallenges.take(challengeOf(1).id)),
        null,
        'the second take',
      );
      expectEqual(
        await within(() => passkeyChallenges.take(id(404))),
        null,
        'an unknown challenge',
      );
      const other = await within(() =>
        passkeyChallenges.take(challengeOf(2).id),
      );
      expectEqual(other?.id, challengeOf(2).id, 'another is still there');
    },
  },
  {
    name: 'a challenge past its time is still returned: judging time is not the store’s job',
    run: async ({ passkeyChallenges, within }) => {
      const old = challengeOf(1, {
        createdAt: '2020-01-01T00:00:00.000Z',
        expiresAt: '2020-01-01T00:05:00.000Z',
      });
      await within(() => passkeyChallenges.create(old));
      expectEqual(
        await within(() => passkeyChallenges.take(old.id)),
        old,
        'the expired challenge',
      );
    },
  },
];
