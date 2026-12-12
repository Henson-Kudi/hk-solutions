import {
  CORE_AUTH_ROUTES,
  CORE_ME_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  STEP_UP_REFUSALS,
  STEP_UP_TOKEN_HEADER,
  codeSent,
  identifierChangeView,
  sessionTokens,
  type SessionTokens,
} from '@hk/contracts/core-api';
import { IDENTITY_ERRORS } from '@hk/core/identity/domain';
import { postgresTestUrl } from '@hk/platform/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { lastCodeOf, stepUpToken } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * Adding or changing a phone number or email over HTTP (ADR 0087, ADR
 * 0092), with core's real services and a real PostgreSQL. The seven days
 * themselves are tested with a fixed clock in the use cases; here a change
 * is moved into the past in its table where a test needs it settled.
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

const PASSWORD = 'Harbour47-quince'; // gitleaks:allow (made up for the tests)
const LINK_BASE = 'https://app.example.com/identifier-change#';
const CHANGE = 'core.identifier.change';

describeWithPostgres(
  'adding or changing a phone number over HTTP (ADR 0092)',
  () => {
    let server: TestServer;
    let numbers = 0;
    let keys = 0;

    const http = () => request(server.app.getHttpServer());
    const table = (name: string) => `${server.schema.name}.${name}`;
    const nextPhone = () => {
      numbers += 1;
      return `+2376000020${String(numbers).padStart(2, '0')}`;
    };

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

    const signIn = async (phone: string): Promise<SessionTokens> => {
      const answer = await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
        identifier: phone,
        password: PASSWORD,
      });
      expect(answer.status).toBe(200);
      return sessionTokens.parse(answer.body);
    };

    const signsInWith = async (phone: string) =>
      (
        await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
          identifier: phone,
          password: PASSWORD,
        })
      ).status === 200;

    /** A person with a verified phone and a password, signed in. */
    const person = async () => {
      const phone = nextPhone();
      await publicly(CORE_AUTH_ROUTES.signUp, {
        name: 'Ida Example',
        phone,
        password: PASSWORD,
      });
      await publicly(CORE_AUTH_ROUTES.verifyCode, {
        identifier: phone,
        code: lastCodeOf(server),
      });
      const tokens = await signIn(phone);
      const auth = `Bearer ${await server.gateway.personToken({
        audience: 'core',
        userId: tokens.userId,
        sessionId: tokens.sessionId,
        signedInAt: new Date().toISOString(),
        setupOnly: false,
      })}`;
      return { phone, tokens, userId: tokens.userId, auth };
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

    /** POST /me/identifier/code: a code to the new phone. */
    const askCode = (auth: string, identifier: string) =>
      http()
        .post(CORE_ME_ROUTES.identifierCode)
        .set('Authorization', auth)
        .send({ identifier });

    /** PUT /me/identifier, with a step-up token or without. */
    const putIdentifier = (
      auth: string,
      key: string,
      body: { identifier: string; code: string },
      token: string | null,
    ) => {
      const sent = http()
        .put(CORE_ME_ROUTES.identifier)
        .set('Authorization', auth)
        .set('Idempotency-Key', key);
      return (
        token === null ? sent : sent.set(STEP_UP_TOKEN_HEADER, token)
      ).send(body);
    };

    /**
     * The whole change as a client makes it: a code to the new phone, a
     * step-up with the password and a code to the current one, then the PUT.
     */
    const change = async (
      who: { auth: string; userId: string },
      newPhone: string,
    ) => {
      const sent = await askCode(who.auth, newPhone);
      expect(sent.status).toBe(200);
      expect(codeSent.parse(sent.body).kind).toBe('phone');
      expect(server.sms.last()?.to).toBe(newPhone);
      const body = { identifier: newPhone, code: lastCodeOf(server) };
      keys += 1;
      const key = `identifier-change-${keys}`;
      const token = await stepUpToken(server, who.auth, {
        action: CHANGE,
        body,
        idempotencyKey: key,
        password: PASSWORD,
      });
      return putIdentifier(who.auth, key, body, token);
    };

    /** The cancel token in the last text message, after the link's "#". */
    const cancelTokenSent = (): string => {
      const text = server.sms.last()?.text ?? '';
      const at = text.indexOf(LINK_BASE);
      expect(at).toBeGreaterThanOrEqual(0);
      return /^hkx_[A-Za-z0-9_-]+/.exec(
        text.slice(at + LINK_BASE.length),
      )?.[0] as string;
    };

    beforeAll(async () => {
      server = await startTestServer(adminUrl as string);
    }, 120_000);

    afterAll(async () => {
      await server?.stop();
    });

    it('is not changed by a session alone: it asks for the step-up first', async () => {
      const { phone, auth } = await person();
      const newPhone = nextPhone();
      await askCode(auth, newPhone);
      const answer = await putIdentifier(
        auth,
        'identifier-no-step-up',
        { identifier: newPhone, code: lastCodeOf(server) },
        null,
      );
      expect(answer.status).toBe(403);
      expect(answer.body).toMatchObject({
        code: STEP_UP_REFUSALS.REQUIRED,
        details: { action: CHANGE },
      });
      expect(await signsInWith(phone)).toBe(true);
      expect(await signsInWith(newPhone)).toBe(false);
    });

    it('changes after a code to the new phone and a step-up; the old phone is told with a cancel link, and an alert is raised', async () => {
      const who = await person();
      const newPhone = nextPhone();
      server.memory.clear();

      const answer = await change(who, newPhone);

      expect(answer.status).toBe(200);
      const view = identifierChangeView.parse(answer.body);
      expect(view).toMatchObject({ kind: 'phone', added: false });
      expect(Date.parse(view.settlesAt) - Date.now()).toBeGreaterThan(
        6.9 * 24 * 60 * 60 * 1000,
      );
      // The notice goes to the old phone, never to the new one.
      expect(server.sms.last()?.to).toBe(who.phone);
      expect(server.sms.last()?.text).toContain('+237*****');
      expect(cancelTokenSent()).toMatch(/^hkx_[A-Za-z0-9_-]{43}$/);
      expect(await signsInWith(newPhone)).toBe(true);
      expect(await signsInWith(who.phone)).toBe(false);

      expect(server.memory.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: 'security alert',
            alert: 'security',
            event: 'identifier_changed',
            userId: who.userId,
            changeId: view.changeId,
            kind: 'phone',
            added: false,
          }),
        ]),
      );
      // Neither phone number, the code nor the token reaches the log.
      const log = server.memory.text();
      for (const secret of [who.phone, newPhone, cancelTokenSent()]) {
        expect(log).not.toContain(secret);
      }
    });

    it('is cancelled by the link: the old phone comes back, every session ends, and a repeat is harmless', async () => {
      const who = await person();
      const other = await signIn(who.phone);
      const newPhone = nextPhone();
      expect((await change(who, newPhone)).status).toBe(200);
      const token = cancelTokenSent();
      server.memory.clear();

      for (let tap = 0; tap < 2; tap += 1) {
        const cancelled = await publicly(
          CORE_AUTH_ROUTES.cancelIdentifierChange,
          { token },
        );
        expect(cancelled.status).toBe(204);
      }

      expect(await signsInWith(who.phone)).toBe(true);
      expect(await signsInWith(newPhone)).toBe(false);
      const sessions = await server.schema.admin.query(
        `select revoke_reason from ${table('sessions')}
        where id = any($1::uuid[]) order by revoke_reason`,
        [[who.tokens.sessionId, other.sessionId]],
      );
      expect(sessions.rows).toEqual([
        { revoke_reason: 'identifier_change_cancelled' },
        { revoke_reason: 'identifier_change_cancelled' },
      ]);
      // The restored phone is told, once, with no link.
      const toldOld = server.sms.sent.filter(
        (message) =>
          message.to === who.phone && message.text.includes('was cancelled'),
      );
      expect(toldOld).toHaveLength(1);
      expect(toldOld[0]?.text).not.toContain('hkx_');
      expect(server.memory.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: 'security alert',
            event: 'identifier_change_cancelled',
            userId: who.userId,
          }),
        ]),
      );

      const unknown = await publicly(CORE_AUTH_ROUTES.cancelIdentifierChange, {
        token: 'hkx_made-up-token-that-nobody-was-sent',
      });
      expect(unknown.status).toBe(404);
      expect(unknown.body).toMatchObject({
        code: IDENTITY_ERRORS.IDENTIFIER_CHANGE_NOT_FOUND,
      });
    });

    it('refuses the link once the seven days are over', async () => {
      const who = await person();
      const answer = await change(who, nextPhone());
      const { changeId } = identifierChangeView.parse(answer.body);
      const token = cancelTokenSent();
      await server.schema.admin.query(
        `update ${table('identifier_changes')}
          set made_at = now() - interval '8 days',
              settles_at = now() - interval '1 day'
        where id = $1`,
        [changeId],
      );
      const late = await publicly(CORE_AUTH_ROUTES.cancelIdentifierChange, {
        token,
      });
      expect(late.status).toBe(409);
      expect(late.body).toMatchObject({
        code: IDENTITY_ERRORS.IDENTIFIER_CHANGE_SETTLED,
      });
    });

    it('allows one change of phone a week, and refuses the phone it already has', async () => {
      const who = await person();
      const same = await askCode(who.auth, who.phone);
      expect(same.status).toBe(409);
      expect(same.body).toMatchObject({
        code: IDENTITY_ERRORS.IDENTIFIER_UNCHANGED,
      });

      const newPhone = nextPhone();
      expect((await change(who, newPhone)).status).toBe(200);
      await forgetCodes(who.userId);
      const again = await askCode(who.auth, nextPhone());
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({
        code: IDENTITY_ERRORS.IDENTIFIER_CHANGE_TOO_SOON,
        details: { kind: 'phone' },
      });
    });

    it('refuses a phone another account holds, and the one a change has just left', async () => {
      const first = await person();
      const second = await person();
      const taken = await askCode(second.auth, first.phone);
      expect(taken.status).toBe(409);
      expect(taken.body).toMatchObject({
        code: IDENTITY_ERRORS.IDENTIFIER_TAKEN,
      });

      // The first moves to a new phone: its old one is held for seven days,
      // so that the link can give it back.
      const oldPhone = first.phone;
      expect((await change(first, nextPhone())).status).toBe(200);
      const held = await askCode(second.auth, oldPhone);
      expect(held.status).toBe(409);
      expect(held.body).toMatchObject({
        code: IDENTITY_ERRORS.IDENTIFIER_TAKEN,
      });
    });

    it('keeps the new phone from starting a recovery for seven days', async () => {
      const who = await person();
      const newPhone = nextPhone();
      expect((await change(who, newPhone)).status).toBe(200);
      // A passkey: what a recovery recovers from.
      await server.schema.admin.query(
        `insert into ${table('passkeys')}
         (id, user_id, credential_id, public_key, sign_count, transports,
          multi_device, backed_up, name, created_at)
       values ($1, $2, $3, 'public-key', 0, '{internal}', true, true,
               'Work phone', now())`,
        [randomUUID(), who.userId, `credential-${randomUUID()}`],
      );
      await forgetCodes(who.userId);
      await publicly(CORE_AUTH_ROUTES.requestRecoveryCode, {
        identifier: newPhone,
      });
      const refused = await publicly(CORE_AUTH_ROUTES.startRecovery, {
        identifier: newPhone,
        code: lastCodeOf(server),
      });
      // A week is told as a date, not as a Retry-After to wait out.
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({
        code: IDENTITY_ERRORS.RECOVERY_IDENTIFIER_NEW,
        details: { usableFrom: expect.any(String) },
      });
    });
  },
);
