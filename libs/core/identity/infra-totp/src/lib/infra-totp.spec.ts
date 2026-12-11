import {
  createAuthenticators,
  createInMemoryIdentityStore,
  createTestOtpCodec,
  createFixedStrongFactors,
} from '@hk/core/identity/application';
import { FixedClock } from '@hk/platform/universal';
import {
  BACKUP_CODE_RULES,
  normalizeBackupCode,
} from '@hk/core/identity/domain';
import { randomBytes } from 'node:crypto';
import { TOTP, URI } from 'otpauth';
import { secureBackupCodeMaker } from './backup-code-maker';
import { createSecretBox, parseSecretBoxKeys } from './secret-box';
import { createTotpEngine } from './totp-engine';

/**
 * RFC 6238, appendix B: the SHA-1 secret is the ASCII "12345678901234567890"
 * (base32 below). The RFC gives eight digits; six digits are their last six.
 */
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // gitleaks:allow (RFC 6238's published test secret)
const RFC_VECTORS: [seconds: number, eightDigits: string][] = [
  [59, '94287082'],
  [1111111109, '07081804'],
  [1111111111, '14050471'],
  [1234567890, '89005924'],
  [2000000000, '69279037'],
  [20000000000, '65353130'],
];

const keyOf = (id: string): string =>
  `${id}:${randomBytes(32).toString('base64')}`;

describe('the TOTP engine (RFC 6238, ADR 0087)', () => {
  const engine = createTotpEngine();

  it.each(RFC_VECTORS)(
    'matches the RFC at %i seconds',
    (seconds, eightDigits) => {
      const at = new Date(seconds * 1000);
      expect(
        engine.matchStep({
          secret: RFC_SECRET,
          code: eightDigits.slice(2),
          at,
        }),
      ).toBe(Math.floor(seconds / 30));
    },
  );

  it('takes a code one step either side of now, giving the step it was for, and no further', () => {
    const at = new Date(1111111111 * 1000);
    const step = Math.floor(1111111111 / 30);
    const code = '050471';
    expect(
      engine.matchStep({
        secret: RFC_SECRET,
        code,
        at: new Date(at.getTime() + 30_000),
      }),
    ).toBe(step);
    expect(
      engine.matchStep({
        secret: RFC_SECRET,
        code,
        at: new Date(at.getTime() - 30_000),
      }),
    ).toBe(step);
    expect(
      engine.matchStep({
        secret: RFC_SECRET,
        code,
        at: new Date(at.getTime() + 61_000),
      }),
    ).toBeNull();
    expect(
      engine.matchStep({ secret: RFC_SECRET, code: '050472', at }),
    ).toBeNull();
  });

  it('makes 160-bit secrets, each new', () => {
    const first = engine.newSecret();
    // 20 bytes is 32 base32 characters.
    expect(first).toMatch(/^[A-Z2-7]{32}$/);
    expect(engine.newSecret()).not.toBe(first);
  });

  it('writes the address apps read from a QR code', () => {
    const uri = new URL(
      engine.uri({ secret: RFC_SECRET, issuer: 'HK', label: 'Esi Example' }),
    );
    expect(uri.protocol).toBe('otpauth:');
    expect(uri.host).toBe('totp');
    expect(decodeURIComponent(uri.pathname)).toBe('/HK:Esi Example');
    expect(Object.fromEntries(uri.searchParams)).toEqual({
      issuer: 'HK',
      secret: RFC_SECRET,
      algorithm: 'SHA1',
      digits: '6',
      period: '30',
    });
  });
});

describe('the secret box (AES-256-GCM, ADR 0087)', () => {
  it('opens what it sealed, sealing the same secret differently each time', () => {
    const box = createSecretBox(parseSecretBoxKeys(keyOf('k1')));
    const first = box.seal('JBSWY3DPEHPK3PXP');
    const second = box.seal('JBSWY3DPEHPK3PXP');
    expect(first.keyId).toBe('k1');
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(first.ciphertext).not.toContain('JBSWY3DPEHPK3PXP');
    expect(box.open(first)).toBe('JBSWY3DPEHPK3PXP');
  });

  it('seals with the first key and opens with any listed, so keys can change', () => {
    const old = keyOf('old');
    const before = createSecretBox(parseSecretBoxKeys(old));
    const sealed = before.seal('secret');
    const after = createSecretBox(parseSecretBoxKeys(`${keyOf('new')},${old}`));
    expect(after.open(sealed)).toBe('secret');
    expect(after.seal('secret').keyId).toBe('new');
    // Once the old key is dropped, what it sealed cannot be opened.
    const dropped = createSecretBox(parseSecretBoxKeys(keyOf('new')));
    expect(() => dropped.open(sealed)).toThrow('gone');
  });

  it('refuses a value that was changed, or passed off under another key', () => {
    const a = keyOf('a');
    const box = createSecretBox(parseSecretBoxKeys(a));
    const sealed = box.seal('secret');
    const raw = Buffer.from(sealed.ciphertext, 'base64url');
    raw[raw.length - 1] = (raw[raw.length - 1] ?? 0) ^ 1;
    expect(() =>
      box.open({ ...sealed, ciphertext: raw.toString('base64url') }),
    ).toThrow();
    expect(() => box.open({ ...sealed, ciphertext: 'c2hvcnQ' })).toThrow(
      'cut short',
    );
    // The same key material under another id does not open it.
    const material = a.slice(a.indexOf(':') + 1);
    const renamed = createSecretBox(parseSecretBoxKeys(`b:${material},${a}`));
    expect(() => renamed.open({ ...sealed, keyId: 'b' })).toThrow();
  });

  it('refuses a setting that is wrong, without naming the key', () => {
    const short = Buffer.alloc(16).toString('base64');
    for (const [setting, message] of [
      ['', 'At least one key'],
      [`:${randomBytes(32).toString('base64')}`, 'id:base64'],
      [`k1:${short}`, 'must be 32 bytes'],
      [`${keyOf('k1')},${keyOf('k1')}`, 'same id'],
    ] as const) {
      let thrown: unknown;
      try {
        parseSecretBoxKeys(setting);
      } catch (error) {
        thrown = error;
      }
      expect(String(thrown)).toContain(message);
      expect(String(thrown)).not.toContain(short);
    }
  });
});

describe('backup codes from the secure random source (ADR 0087)', () => {
  it('are ten characters of the alphabet, each new', () => {
    const codes = Array.from({ length: 50 }, secureBackupCodeMaker);
    for (const code of codes) {
      expect(code).toHaveLength(BACKUP_CODE_RULES.length);
      expect(normalizeBackupCode(code)).toBe(code);
    }
    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe('the adapters together, in the use case (ADR 0087)', () => {
  it('set up an authenticator whose codes a real app would make, and keep its secret sealed', async () => {
    const store = createInMemoryIdentityStore();
    const clock = new FixedClock('2026-12-11T10:00:00.000Z');
    const engine = createTotpEngine();
    const authenticators = createAuthenticators({
      strongFactors: createFixedStrongFactors(),
      users: store.users,
      authenticators: store.authenticators,
      backupCodes: store.backupCodes,
      unitOfWork: store.unitOfWork,
      totp: engine,
      secretBox: createSecretBox(parseSecretBoxKeys(keyOf('k1'))),
      makeBackupCode: secureBackupCodeMaker,
      otpCodec: createTestOtpCodec(),
      clock,
      appName: 'HK',
    });
    const user = await store.users.create({
      id: '018f0000-0000-7000-8000-00000000b0b1',
      name: 'Esi Example',
      locale: 'en',
      identifiers: [{ kind: 'phone', value: '+237600000202' }],
      passwordHash: null,
      createdAt: '2026-12-11T10:00:00.000Z',
    });
    await store.users.markIdentifierVerified(
      user.id,
      { kind: 'phone', value: '+237600000202' },
      '2026-12-11T10:00:00.000Z',
    );
    const prepared = await authenticators.prepare({ userId: user.id });
    // What the person's app shows: otpauth reading the same address.
    const app = URI.parse(prepared.uri) as TOTP;
    const at = () => clock.now().getTime();
    await authenticators.check({
      userId: user.id,
      code: app.generate({ timestamp: at() }),
    });
    await authenticators.turnOn({ userId: user.id });
    clock.advance(30_000);
    expect(
      await authenticators.prove({
        userId: user.id,
        code: app.generate({ timestamp: at() }),
      }),
    ).toBe(true);
    const stored = await store.authenticators.find(user.id);
    expect(stored?.secret.keyId).toBe('k1');
    expect(stored?.secret.ciphertext).not.toContain(prepared.secret);
  });
});
