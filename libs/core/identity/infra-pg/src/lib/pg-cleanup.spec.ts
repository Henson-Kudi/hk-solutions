import { randomUUID } from 'node:crypto';
import { createDatabase, type Database } from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { FixedClock } from '@hk/platform/universal';
import { Client } from 'pg';
import { createPgIdentityCleanup, type IdentityCleanupJob } from './pg-cleanup';
import { identityTables, type IdentityTables } from './schema';

/**
 * The jobs that clear identity's tables (ADR 0073), on a real PostgreSQL.
 * Every name, number and hash here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const NOW = new Date('2026-12-05T12:00:00.000Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);
const ahead = (ms: number): Date => new Date(NOW.getTime() + ms);

describeWithPostgres("clearing identity's tables", () => {
  let schema: TestSchema<IdentityTables>;
  let database: Database;
  let clock: FixedClock;
  let userId: string;

  const jobsOf = (
    options: { batchSize?: number; sessionBatchSize?: number } = {},
  ): Record<string, IdentityCleanupJob> =>
    Object.fromEntries(
      createPgIdentityCleanup({
        database,
        tables: schema.tables,
        clock,
        ...options,
      }).map((job) => [job.name, job]),
    );

  const at = (name: string): string => `${schema.name}.${name}`;

  const idsIn = async (name: string): Promise<string[]> =>
    (
      await schema.admin.query<{ id: string }>(
        `select id from ${at(name)} order by id`,
      )
    ).rows.map((row) => row.id);

  const addCode = async (
    expiresAt: Date,
    consumedAt?: Date,
  ): Promise<string> => {
    const id = randomUUID();
    await schema.admin.query(
      `insert into ${at('otp_challenges')}
         (id, user_id, identifier_kind, identifier_value, purpose, channel,
          code_hash, created_at, expires_at, consumed_at)
       values ($1, $2, 'phone', '+237600000001', 'login', 'sms', 'hash', $3, $4, $5)`,
      [
        id,
        userId,
        new Date(expiresAt.getTime() - 10 * MINUTE),
        expiresAt,
        consumedAt ?? null,
      ],
    );
    return id;
  };

  const addStepUp = async (expiresAt: Date): Promise<string> => {
    const id = randomUUID();
    await schema.admin.query(
      `insert into ${at('step_up_starts')}
         (id, user_id, session_id, action, service, request_hash,
          idempotency_key, factor, code_hash, answers, created_at, expires_at)
       values ($1, $2, $3, 'core.passkeys.remove', 'core', 'hash', 'key-1',
               'code', 'hash', 0, $4, $5)`,
      [
        id,
        userId,
        randomUUID(),
        new Date(expiresAt.getTime() - 5 * MINUTE),
        expiresAt,
      ],
    );
    return id;
  };

  const addChallenge = async (expiresAt: Date): Promise<string> => {
    const id = randomUUID();
    await schema.admin.query(
      `insert into ${at('passkey_challenges')}
         (id, ceremony, user_id, challenge, created_at, expires_at)
       values ($1, 'authentication', null, 'challenge', $2, $3)`,
      [id, new Date(expiresAt.getTime() - 5 * MINUTE), expiresAt],
    );
    return id;
  };

  const addSession = async (
    lastUsedAt: Date,
    revokedAt?: Date,
  ): Promise<string> => {
    const id = randomUUID();
    await schema.admin.query(
      `insert into ${at('sessions')}
         (id, user_id, method, created_at, last_used_at, revoked_at, revoke_reason)
       values ($1, $2, 'password', $3, $3, $4, $5)`,
      [
        id,
        userId,
        lastUsedAt,
        revokedAt ?? null,
        revokedAt ? 'signed_out' : null,
      ],
    );
    return id;
  };

  /** A pair whose refresh token works until `refreshExpiresAt`; replaced at `rotatedAt` when given. */
  const addPair = async (
    sessionId: string,
    refreshExpiresAt: Date,
    rotatedAt?: Date,
  ): Promise<string> => {
    const id = randomUUID();
    const issuedAt = new Date(refreshExpiresAt.getTime() - 30 * DAY);
    await schema.admin.query(
      `insert into ${at('session_token_pairs')}
         (id, session_id, access_hash, refresh_hash, issued_at,
          access_expires_at, refresh_expires_at, rotated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        sessionId,
        `access-${id}`,
        `refresh-${id}`,
        issuedAt,
        new Date(issuedAt.getTime() + 15 * MINUTE),
        refreshExpiresAt,
        rotatedAt ?? null,
      ],
    );
    return id;
  };

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'identitycleanup',
      define: (pgSchema) => identityTables(pgSchema),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'identity-cleanup-spec',
    });
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    clock = new FixedClock(NOW);
    await schema.truncate('otp_challenges', 'passkey_challenges');
    // Sessions and their pairs go with their users.
    await schema.admin.query(`delete from ${at('users')}`);
    userId = randomUUID();
    await schema.admin.query(
      `insert into ${at('users')} (id, name, locale, status, created_at)
       values ($1, 'Ada Example', 'en', 'active', now())`,
      [userId],
    );
  });

  it('has a job for each kind of row, in this order', () => {
    expect(Object.keys(jobsOf())).toEqual([
      'expired one-time codes',
      'expired passkey challenges',
      'expired step-ups',
      'abandoned authenticator setups',
      'expired pending sign-ins',
      'old recoveries',
      'old identifier changes',
      'replaced token pairs',
      'signed-out sessions',
      'unused sessions',
    ]);
    expect(Object.values(jobsOf()).map((job) => job.batchSize)).toEqual([
      1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 100, 100,
    ]);
  });

  describe('one-time codes', () => {
    it('deletes a code a day after it expired, used or not, and keeps the rest', async () => {
      await addCode(ago(DAY + SECOND));
      await addCode(ago(2 * DAY), ago(2 * DAY + MINUTE));
      // Exactly a day: gone.
      await addCode(ago(DAY));
      const recent = await addCode(ago(DAY - SECOND));
      const live = await addCode(ahead(5 * MINUTE));

      const deleted = await jobsOf()['expired one-time codes']?.purge();

      expect(deleted).toBe(3);
      expect(await idsIn('otp_challenges')).toEqual([recent, live].sort());
    });
  });

  describe('passkey challenges', () => {
    it('deletes a challenge a day after it expired, and keeps the rest', async () => {
      await addChallenge(ago(DAY + SECOND));
      await addChallenge(ago(3 * DAY));
      const recent = await addChallenge(ago(DAY - SECOND));
      const live = await addChallenge(ahead(MINUTE));

      const deleted = await jobsOf()['expired passkey challenges']?.purge();

      expect(deleted).toBe(2);
      expect(await idsIn('passkey_challenges')).toEqual([recent, live].sort());
    });
  });

  describe('step-ups', () => {
    it('deletes a step-up nobody finished a day after it expired, and keeps the rest', async () => {
      await addStepUp(ago(DAY + SECOND));
      await addStepUp(ago(DAY));
      const recent = await addStepUp(ago(DAY - SECOND));
      const live = await addStepUp(ahead(MINUTE));

      const deleted = await jobsOf()['expired step-ups']?.purge();

      expect(deleted).toBe(2);
      expect(await idsIn('step_up_starts')).toEqual([recent, live].sort());
    });
  });

  describe('authenticator setups (ADR 0087)', () => {
    const TEN_MINUTES = 10 * MINUTE;

    const addPerson = async (): Promise<string> => {
      const id = randomUUID();
      await schema.admin.query(
        `insert into ${at('users')} (id, name, locale, status, created_at)
         values ($1, 'Ada Example', 'en', 'active', now())`,
        [id],
      );
      return id;
    };
    const addSetup = async (expiresAt: Date | null): Promise<string> => {
      const person = await addPerson();
      await schema.admin.query(
        `insert into ${at('authenticators')}
           (user_id, status, secret_ciphertext, secret_key_id, checks,
            created_at, confirmed_at, expires_at)
         values ($1, $2, 'c2VhbGVk', 'k1', 0, now(), $3, $4)`,
        [
          person,
          expiresAt ? 'pending' : 'active',
          expiresAt ? null : ago(3 * DAY),
          expiresAt,
        ],
      );
      return person;
    };
    const addCodes = async (set: string, createdAt: Date): Promise<string> => {
      const person = await addPerson();
      await schema.admin.query(
        `insert into ${at('backup_codes')}
           (user_id, code_set, code_hash, created_at)
         values ($1, $2, 'hash-1', $3), ($1, $2, 'hash-2', $3)`,
        [person, set, createdAt],
      );
      return person;
    };
    const peopleIn = async (name: string): Promise<string[]> => {
      const rows = await schema.admin.query<{ user_id: string }>(
        `select distinct user_id from ${at(name)} order by user_id`,
      );
      return rows.rows.map((row) => row.user_id);
    };

    it('deletes a setup and new codes nobody turned on, a day after they expired, and keeps the rest', async () => {
      await addSetup(ago(DAY + SECOND));
      await addSetup(ago(DAY));
      const recent = await addSetup(ago(DAY - SECOND));
      const on = await addSetup(null);
      // Codes expire ten minutes after they were made.
      await addCodes('pending', ago(DAY + TEN_MINUTES + SECOND));
      const recentCodes = await addCodes(
        'pending',
        ago(DAY + TEN_MINUTES - SECOND),
      );
      const working = await addCodes('active', ago(30 * DAY));

      const deleted = await jobsOf()['abandoned authenticator setups']?.purge();

      expect(deleted).toBe(4);
      expect(await peopleIn('authenticators')).toEqual([recent, on].sort());
      expect(await peopleIn('backup_codes')).toEqual(
        [recentCodes, working].sort(),
      );
    });
  });

  describe('pending sign-ins (ADR 0088)', () => {
    const addPending = async (expiresAt: Date): Promise<string> => {
      const id = randomUUID();
      await schema.admin.query(
        `insert into ${at('pending_sign_ins')}
           (id, token_hash, user_id, method, checks, created_at, expires_at)
         values ($1, $2, $3, 'password', 0, now(), $4)`,
        [id, `hash-${id}`, userId, expiresAt],
      );
      return id;
    };

    it('deletes a pending sign-in a day after it expired, and keeps the rest', async () => {
      await addPending(ago(DAY + SECOND));
      await addPending(ago(DAY));
      const recent = await addPending(ago(DAY - SECOND));
      const live = await addPending(ahead(MINUTE));

      const deleted = await jobsOf()['expired pending sign-ins']?.purge();

      expect(deleted).toBe(2);
      expect(await idsIn('pending_sign_ins')).toEqual([recent, live].sort());
    });
  });

  describe('recoveries (ADR 0090)', () => {
    const addRecovery = async (
      status: 'open' | 'cancelled' | 'completed' | 'expired',
      startedAt: Date,
      expiresAt: Date,
    ): Promise<string> => {
      const id = randomUUID();
      const readyAt = new Date((startedAt.getTime() + expiresAt.getTime()) / 2);
      await schema.admin.query(
        `insert into ${at('recovery_requests')}
           (id, user_id, identifier_kind, identifier_value, cancel_token_hash,
            status, started_at, ready_at, expires_at, ended_at, cancelled_by)
         values ($1, $2, 'phone', '+237600000801', $3, $4, $5, $6, $7, $8, $9)`,
        [
          id,
          userId,
          `hash-${id}`,
          status,
          startedAt,
          readyAt,
          expiresAt,
          status === 'open' ? null : expiresAt,
          status === 'cancelled' ? 'link' : null,
        ],
      );
      return id;
    };

    it('deletes a recovery a year after it started, once over, and keeps the rest', async () => {
      const YEAR = 365 * DAY;
      await addRecovery('cancelled', ago(YEAR + SECOND), ago(YEAR - 10 * DAY));
      await addRecovery('expired', ago(YEAR), ago(YEAR - 10 * DAY));
      // Never ended by anyone: long past its end, so it goes too.
      await addRecovery('open', ago(YEAR + DAY), ago(YEAR - 10 * DAY));
      const recent = await addRecovery(
        'completed',
        ago(YEAR - SECOND),
        ago(YEAR - 10 * DAY),
      );

      const deleted = await jobsOf()['old recoveries']?.purge();

      expect(deleted).toBe(3);
      expect(await idsIn('recovery_requests')).toEqual([recent]);
    });
  });

  describe('changes of phone number or email (ADR 0092)', () => {
    const addChange = async (madeAt: Date): Promise<string> => {
      const id = randomUUID();
      await schema.admin.query(
        `insert into ${at('identifier_changes')}
           (id, user_id, kind, old_value, new_value, cancel_token_hash,
            status, made_at, settles_at)
         values ($1, $2, 'phone', '+237600000811', '+237600000812', $3,
                 'made', $4, $5)`,
        [
          id,
          userId,
          `hash-${id}`,
          madeAt,
          new Date(madeAt.getTime() + 7 * DAY),
        ],
      );
      return id;
    };

    it('deletes a change a year after it was made, and keeps the rest', async () => {
      const YEAR = 365 * DAY;
      await addChange(ago(YEAR + SECOND));
      await addChange(ago(YEAR));
      const recent = await addChange(ago(YEAR - SECOND));

      const deleted = await jobsOf()['old identifier changes']?.purge();

      expect(deleted).toBe(2);
      expect(await idsIn('identifier_changes')).toEqual([recent]);
    });
  });

  describe('token pairs', () => {
    it('deletes a replaced pair 30 days after its refresh token stopped working, and keeps the rest', async () => {
      const session = await addSession(ago(MINUTE));
      await addPair(session, ago(30 * DAY + SECOND), ago(50 * DAY));
      // Still able to show its refresh token was used twice.
      const recentlyExpired = await addPair(
        session,
        ago(30 * DAY - SECOND),
        ago(40 * DAY),
      );
      const replacedLive = await addPair(session, ahead(DAY), ago(MINUTE));
      const current = await addPair(session, ahead(30 * DAY));

      const deleted = await jobsOf()['replaced token pairs']?.purge();

      expect(deleted).toBe(1);
      expect(await idsIn('session_token_pairs')).toEqual(
        [recentlyExpired, replacedLive, current].sort(),
      );
    });

    it("never deletes a session's current pair, however long ago it expired", async () => {
      const session = await addSession(ago(200 * DAY));
      const current = await addPair(session, ago(170 * DAY));

      await jobsOf()['replaced token pairs']?.purge();

      expect(await idsIn('session_token_pairs')).toEqual([current]);
    });
  });

  describe('sessions', () => {
    it('deletes a session 90 days after it was signed out, with its pairs', async () => {
      const old = await addSession(ago(100 * DAY), ago(90 * DAY + SECOND));
      await addPair(old, ago(60 * DAY), ago(90 * DAY + SECOND));
      await addPair(old, ago(70 * DAY), ago(100 * DAY));
      const recent = await addSession(ago(100 * DAY), ago(90 * DAY - SECOND));
      const recentPair = await addPair(recent, ago(60 * DAY), ago(90 * DAY));
      const live = await addSession(ago(MINUTE));
      const livePair = await addPair(live, ahead(30 * DAY));

      const deleted = await jobsOf()['signed-out sessions']?.purge();

      expect(deleted).toBe(1);
      expect(await idsIn('sessions')).toEqual([recent, live].sort());
      expect(await idsIn('session_token_pairs')).toEqual(
        [recentPair, livePair].sort(),
      );
    });

    it('deletes a session nobody used for 30 days and then 90 more, with its pairs', async () => {
      // Its refresh token stopped working 90 days and a second ago.
      const old = await addSession(ago(120 * DAY + SECOND));
      await addPair(old, ago(90 * DAY + SECOND));
      const recent = await addSession(ago(120 * DAY - SECOND));
      const recentPair = await addPair(recent, ago(90 * DAY - SECOND));
      const used = await addSession(ago(DAY));
      const usedPair = await addPair(used, ahead(29 * DAY));

      const deleted = await jobsOf()['unused sessions']?.purge();

      expect(deleted).toBe(1);
      expect(await idsIn('sessions')).toEqual([recent, used].sort());
      expect(await idsIn('session_token_pairs')).toEqual(
        [recentPair, usedPair].sort(),
      );
    });

    it('keeps an unused session while any of its refresh tokens is inside the time, whatever its last use says', async () => {
      const session = await addSession(ago(200 * DAY));
      const pair = await addPair(session, ago(89 * DAY));

      const deleted = await jobsOf()['unused sessions']?.purge();

      expect(deleted).toBe(0);
      expect(await idsIn('sessions')).toEqual([session]);
      expect(await idsIn('session_token_pairs')).toEqual([pair]);
    });

    it('keeps a session used within the last 120 days, even with no pair left to say so', async () => {
      const session = await addSession(ago(120 * DAY - SECOND));

      expect(await jobsOf()['unused sessions']?.purge()).toBe(0);
      expect(await idsIn('sessions')).toEqual([session]);
    });

    it('leaves a signed-out session to its own job', async () => {
      const session = await addSession(ago(200 * DAY), ago(10 * DAY));

      expect(await jobsOf()['unused sessions']?.purge()).toBe(0);
      expect(await idsIn('sessions')).toEqual([session]);
    });
  });

  describe('every job', () => {
    it('deletes one batch per call, oldest first', async () => {
      await addCode(ago(5 * DAY));
      await addCode(ago(4 * DAY));
      const newest = await addCode(ago(3 * DAY));
      const job = jobsOf({ batchSize: 2 })['expired one-time codes'];

      expect(await job?.purge()).toBe(2);
      expect(await idsIn('otp_challenges')).toEqual([newest]);
      expect(await job?.purge()).toBe(1);
      expect(await job?.purge()).toBe(0);
    });

    it('deletes sessions in batches of their own size', async () => {
      for (let index = 0; index < 3; index += 1) {
        await addSession(ago(200 * DAY), ago((100 + index) * DAY));
      }
      const job = jobsOf({ sessionBatchSize: 2 })['signed-out sessions'];

      expect(await job?.purge()).toBe(2);
      expect(await job?.purge()).toBe(1);
    });

    it('skips a row another transaction holds, without waiting for it', async () => {
      const held = await addCode(ago(3 * DAY));
      await addCode(ago(2 * DAY));
      const other = new Client({ connectionString: adminUrl as string });
      await other.connect();
      try {
        await other.query('begin');
        await other.query(
          `select id from ${at('otp_challenges')} where id = $1 for update`,
          [held],
        );

        const started = Date.now();
        const deleted = await jobsOf()['expired one-time codes']?.purge();

        expect(Date.now() - started).toBeLessThan(2_000);
        expect(deleted).toBe(1);
        expect(await idsIn('otp_challenges')).toEqual([held]);
      } finally {
        await other.query('rollback');
        await other.end();
      }
    });

    it('uses the clock it is given', async () => {
      await addCode(ago(DAY - SECOND));
      const job = jobsOf()['expired one-time codes'];

      expect(await job?.purge()).toBe(0);
      clock.set(ahead(2 * SECOND));
      expect(await job?.purge()).toBe(1);
    });
  });
});
