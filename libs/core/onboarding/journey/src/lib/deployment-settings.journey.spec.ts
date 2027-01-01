import {
  testSecretBox,
  testStepUpSigning,
} from '@hk/core/identity/application';
import { randomBytes } from 'node:crypto';
import { assembleCore, type Core } from '@hk/core/assembly';
import {
  createFakeEmailSender,
  createFakeSmsSender,
} from '@hk/core/comms/application';
import { coreTables, type CoreTables } from '@hk/core/schema';
import { aePack } from '@hk/country-packs/ae';
import { cmPack } from '@hk/country-packs/cm';
import { createPackRegistry } from '@hk/country-packs/kernel';
import { createDatabase, type Database } from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import {
  FixedClock,
  createUuidV7Generator,
  isDomainError,
} from '@hk/platform/universal';

/**
 * What a deployment decides reaches the services (@hk/core/assembly): the
 * key of the one-time codes, how hard a password is to hash, the name
 * people see in a message.
 *
 * The journey would pass with any key and any name. A server that ignored
 * its key and used a fixed one would work just as well, and would be open
 * to anyone who read the code. So each is tested here by making core twice
 * with two values and telling them apart.
 *
 * Every name, phone number and password here is invented.
 */
const PASSWORD = 'Sunrise42-blue'; // gitleaks:allow (made up for the tests)

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('what a deployment decides', () => {
  let schema: TestSchema<CoreTables>;
  let database: Database;
  const clock = new FixedClock('2026-12-04T09:00:00.000Z');
  let people = 0;

  /** Core as one deployment would make it, with its own fake phone network. */
  const deployment = (
    settings: Partial<Parameters<typeof assembleCore>[0]['identity']>,
  ): { core: Core; sms: ReturnType<typeof createFakeSmsSender> } => {
    const sms = createFakeSmsSender(clock);
    const core = assembleCore({
      database,
      tables: schema.tables,
      packs: createPackRegistry([cmPack, aePack]),
      registrationIndexKey: randomBytes(32),
      clock,
      newId: createUuidV7Generator(),
      identity: {
        otpSecret: randomBytes(32),
        passwordHashing: { memoryKiB: 64, passes: 2, parallelism: 1 },
        appName: 'HK',
        inviteLink: (token) => `https://app.example.com/invite#${token}`,
        staffInviteLink: (token) => `https://admin.example.com/join#${token}`,
        recoveryLink: (token) => `https://app.example.com/recovery#${token}`,
        identifierChangeLink: (token) =>
          `https://app.example.com/identifier-change#${token}`,
        // Not what these tests are about.
        warn: () => undefined,
        // Off: no domain is set for them here.
        passkeyVerifier: null,
        // Not what these tests are about (ADR 0086).
        stepUp: testStepUpSigning,
        authenticatorSecrets: testSecretBox,
        ...settings,
      },
      senders: { sms, email: createFakeEmailSender(clock) },
      billingSettings: {
        priceMoveNoticeDays: 30,
        renewalLeadDays: 7,
        chargeValidDays: 7,
        expiryMarginHours: 48,
      },
    });
    return { core, sms };
  };

  const nextPhone = (): string => {
    people += 1;
    return `+2376000002${String(people).padStart(2, '0')}`;
  };

  const codeIn = (text: string | undefined): string =>
    /\b(\d{6})\b/.exec(text ?? '')?.[1] ?? '';

  const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
    try {
      await action();
    } catch (error) {
      return isDomainError(error) ? error.code : (error as Error).message;
    }
    return 'nothing was thrown';
  };

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'deployment',
      define: (pgSchema) => coreTables(pgSchema),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'deployment-spec',
      maxConnections: 4,
    });
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  it('keys the one-time codes with its own secret: a code checks out only where it was made', async () => {
    const ours = deployment({});
    // The same database, another key: a server that did not use its secret
    // would accept the code here too.
    const other = deployment({});
    const phone = nextPhone();

    await ours.core.accounts.signUp({
      name: 'Ada Example',
      phone,
      password: PASSWORD,
    });
    const code = codeIn(ours.sms.last()?.text);
    expect(code).toMatch(/^\d{6}$/);

    expect(
      await errorOf(() =>
        other.core.accounts.verifyCode({ identifier: phone, code }),
      ),
    ).toBe('IDENTITY_OTP_INVALID');
    const verified = await ours.core.accounts.verifyCode({
      identifier: phone,
      code,
    });
    expect(verified.complete).toBe(true);
  });

  it('accepts a code on another server that has the same secret', async () => {
    // Two copies of the server behind one address must agree.
    const otpSecret = randomBytes(32);
    const first = deployment({ otpSecret });
    const second = deployment({ otpSecret });
    const phone = nextPhone();

    await first.core.accounts.signUp({
      name: 'Ada Example',
      phone,
      password: PASSWORD,
    });
    const verified = await second.core.accounts.verifyCode({
      identifier: phone,
      code: codeIn(first.sms.last()?.text),
    });

    expect(verified.complete).toBe(true);
  });

  it('refuses a secret too short to be one', () => {
    expect(() => deployment({ otpSecret: randomBytes(8) })).toThrow();
  });

  it('hashes a password as hard as it is told to', async () => {
    const hashMadeWith = async (
      passwordHashing: Parameters<typeof deployment>[0]['passwordHashing'],
    ): Promise<string> => {
      const signedUp = await deployment({
        passwordHashing,
      }).core.accounts.signUp({
        name: 'Ada Example',
        phone: nextPhone(),
        password: PASSWORD,
      });
      const found = await schema.admin.query(
        `select password_hash from ${schema.name}.users where id = $1`,
        [signedUp.userId],
      );
      return found.rows[0].password_hash as string;
    };

    expect(
      await hashMadeWith({ memoryKiB: 64, passes: 2, parallelism: 1 }),
    ).toMatch(/^\$argon2id\$v=19\$m=64,t=2,p=1\$/);
    expect(
      await hashMadeWith({ memoryKiB: 128, passes: 3, parallelism: 1 }),
    ).toMatch(/^\$argon2id\$v=19\$m=128,t=3,p=1\$/);
  });

  it('signs its messages with the name it is given', async () => {
    const zebra = deployment({ appName: 'Zebra Books' });

    await zebra.core.accounts.signUp({
      name: 'Ada Example',
      phone: nextPhone(),
      password: PASSWORD,
    });

    expect(zebra.sms.last()?.text).toContain('Zebra Books');
    expect(zebra.sms.last()?.text).not.toContain('HK');
  });
});
