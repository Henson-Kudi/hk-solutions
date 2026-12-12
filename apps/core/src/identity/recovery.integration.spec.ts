import {
  CORE_AUTH_ROUTES,
  CORE_ME_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  codeSent,
  openRecovery,
  recoveryCompleted,
  recoveryView,
  sessionTokens,
  type SessionTokens,
} from '@hk/contracts/core-api';
import { IDENTITY_ERRORS } from '@hk/core/identity/domain';
import { postgresTestUrl } from '@hk/platform/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { lastCodeOf } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * Tier 2 recovery over HTTP (ADR 0087, ADR 0090), with core's real
 * services and a real PostgreSQL. The wait itself is tested with a fixed
 * clock in the use cases; here, where the clock is the real one, a
 * recovery is moved into the past in its table to complete it.
 * Needs HK_TEST_DATABASE_URL.
 *
 * Every name, phone number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

const PASSWORD = 'Lantern58-cobalt'; // gitleaks:allow (made up for the tests)
const LINK_BASE = 'https://app.example.com/recovery#';

describeWithPostgres('tier 2 recovery over HTTP (ADR 0090)', () => {
  let server: TestServer;
  let people = 0;

  const http = () => request(server.app.getHttpServer());
  const table = (name: string) => `${server.schema.name}.${name}`;

  const publicly = async (route: string, body: object = {}) =>
    http()
      .post(route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.serviceToken({
          audience: 'core',
          scopes: [GATEWAY_FORWARD_SCOPE],
        })}`,
      )
      .send(body);

  /**
   * A person with a verified phone, a password and one passkey, signed in:
   * a passkey is what tier 2 recovers from.
   */
  const person = async () => {
    people += 1;
    const phone = `+2376000010${String(people).padStart(2, '0')}`;
    await publicly(CORE_AUTH_ROUTES.signUp, {
      name: 'Sol Example',
      phone,
      password: PASSWORD,
    });
    await publicly(CORE_AUTH_ROUTES.verifyCode, {
      identifier: phone,
      code: lastCodeOf(server),
    });
    const answer = await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
      identifier: phone,
      password: PASSWORD,
    });
    expect(answer.status).toBe(200);
    const tokens: SessionTokens = sessionTokens.parse(answer.body);
    await server.schema.admin.query(
      `insert into ${table('passkeys')}
         (id, user_id, credential_id, public_key, sign_count, transports,
          multi_device, backed_up, name, created_at)
       values ($1, $2, $3, 'public-key', 0, '{internal}', true, true,
               'Work phone', now())`,
      [randomUUID(), tokens.userId, `credential-${randomUUID()}`],
    );
    return {
      phone,
      userId: tokens.userId,
      sessionId: tokens.sessionId,
      auth: `Bearer ${await server.gateway.personToken({
        audience: 'core',
        userId: tokens.userId,
        sessionId: tokens.sessionId,
        signedInAt: new Date().toISOString(),
        setupOnly: false,
      })}`,
    };
  };

  /** Asks for a code and starts a recovery with it. */
  const start = async (phone: string) => {
    const sent = await publicly(CORE_AUTH_ROUTES.requestRecoveryCode, {
      identifier: phone,
    });
    expect(sent.status).toBe(200);
    expect(codeSent.parse(sent.body).kind).toBe('phone');
    return publicly(CORE_AUTH_ROUTES.startRecovery, {
      identifier: phone,
      code: lastCodeOf(server),
    });
  };

  /**
   * Forgets the codes sent to the person, so that the next is not held
   * back by the one-a-minute resend limit (ADR 0016).
   */
  const forgetCodes = (userId: string) =>
    server.schema.admin.query(
      `delete from ${table('otp_challenges')} where user_id = $1`,
      [userId],
    );

  /** The cancel token in the last text message, after the link's "#". */
  const cancelTokenSent = (): string => {
    const text = server.sms.last()?.text ?? '';
    const at = text.indexOf(LINK_BASE);
    expect(at).toBeGreaterThanOrEqual(0);
    return /^hkc_[A-Za-z0-9_-]+/.exec(
      text.slice(at + LINK_BASE.length),
    )?.[0] as string;
  };

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('starts with a code, tells the phone with a cancel link, and raises a security alert', async () => {
    const { phone, userId } = await person();
    server.memory.clear();
    const started = await start(phone);
    expect(started.status).toBe(201);
    const view = recoveryView.parse(started.body);
    // 72 hours: this person owns no business.
    expect(Date.parse(view.readyAt) - Date.now()).toBeGreaterThan(
      71 * 60 * 60 * 1000,
    );
    expect(cancelTokenSent()).toMatch(/^hkc_[A-Za-z0-9_-]{43}$/);
    expect(server.memory.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: 'security alert',
          alert: 'security',
          event: 'recovery_started',
          userId,
          recoveryId: view.recoveryId,
          repeat: false,
        }),
      ]),
    );
    // Neither the phone number nor the token reaches the log.
    expect(server.memory.text()).not.toContain(phone);
    expect(server.memory.text()).not.toContain(cancelTokenSent());
  });

  it('is shown to every session of the person, which can cancel it', async () => {
    const { phone, auth } = await person();
    const view = recoveryView.parse((await start(phone)).body);
    const shown = await http()
      .get(CORE_ME_ROUTES.recovery)
      .set('Authorization', auth);
    expect(shown.status).toBe(200);
    expect(openRecovery.parse(shown.body)).toEqual({ recovery: view });

    const cancelled = await http()
      .delete(CORE_ME_ROUTES.recovery)
      .set('Authorization', auth);
    expect(cancelled.status).toBe(204);
    const after = await http()
      .get(CORE_ME_ROUTES.recovery)
      .set('Authorization', auth);
    expect(after.body).toEqual({ recovery: null });
    const again = await http()
      .delete(CORE_ME_ROUTES.recovery)
      .set('Authorization', auth);
    expect(again.status).toBe(404);
    expect(again.body).toMatchObject({
      code: IDENTITY_ERRORS.RECOVERY_NOT_FOUND,
    });
  });

  it('is cancelled by the link in the message, twice without harm, and then waits a day', async () => {
    const { phone, userId } = await person();
    await start(phone);
    const token = cancelTokenSent();
    for (let tap = 0; tap < 2; tap += 1) {
      const cancelled = await publicly(CORE_AUTH_ROUTES.cancelRecovery, {
        token,
      });
      expect(cancelled.status).toBe(204);
    }
    const unknown = await publicly(CORE_AUTH_ROUTES.cancelRecovery, {
      token: 'hkc_made-up-token-that-nobody-was-sent',
    });
    expect(unknown.status).toBe(404);

    // Another start within a day: wait, then try again.
    await forgetCodes(userId);
    const refused = await start(phone);
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({
      code: IDENTITY_ERRORS.RECOVERY_BLOCKED,
    });
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(
      23 * 60 * 60,
    );
  });

  it('cannot be completed before the wait is over', async () => {
    const { phone, userId } = await person();
    await start(phone);
    await forgetCodes(userId);
    await publicly(CORE_AUTH_ROUTES.requestRecoveryCode, { identifier: phone });
    const early = await publicly(CORE_AUTH_ROUTES.completeRecovery, {
      identifier: phone,
      code: lastCodeOf(server),
    });
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({
      code: IDENTITY_ERRORS.RECOVERY_WAITING,
    });
  });

  it('completes after the wait: removes the passkey, ends every session, and says so', async () => {
    const { phone, userId, sessionId } = await person();
    const view = recoveryView.parse((await start(phone)).body);
    // Four days ago, ready a day ago: the wait is over.
    await server.schema.admin.query(
      `update ${table('recovery_requests')}
          set started_at = now() - interval '4 days',
              ready_at = now() - interval '1 day'
        where id = $1`,
      [view.recoveryId],
    );
    await forgetCodes(userId);
    await publicly(CORE_AUTH_ROUTES.requestRecoveryCode, { identifier: phone });
    server.memory.clear();
    const completed = await publicly(CORE_AUTH_ROUTES.completeRecovery, {
      identifier: phone,
      code: lastCodeOf(server),
    });
    expect(completed.status).toBe(200);
    expect(recoveryCompleted.parse(completed.body)).toEqual({
      removedPasskeys: 1,
    });

    const passkeys = await server.schema.admin.query(
      `select count(*)::int as n from ${table('passkeys')} where user_id = $1`,
      [userId],
    );
    expect(passkeys.rows).toEqual([{ n: 0 }]);
    const session = await server.schema.admin.query(
      `select revoke_reason from ${table('sessions')} where id = $1`,
      [sessionId],
    );
    expect(session.rows).toEqual([{ revoke_reason: 'recovered' }]);
    expect(server.sms.last()?.text).toContain('Work phone');
    expect(server.memory.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: 'security alert',
          event: 'recovery_completed',
          userId,
        }),
      ]),
    );

    // The person signs in again with their password.
    const signIn = await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
      identifier: phone,
      password: PASSWORD,
    });
    expect(signIn.status).toBe(200);
  });

  it('answers a number with no account as it would a real one, and sends nothing', async () => {
    const before = server.sms.sent.length;
    const sent = await publicly(CORE_AUTH_ROUTES.requestRecoveryCode, {
      identifier: '+237600001099',
    });
    expect(sent.status).toBe(200);
    expect(codeSent.parse(sent.body).kind).toBe('phone');
    expect(server.sms.sent).toHaveLength(before);
  });
});
