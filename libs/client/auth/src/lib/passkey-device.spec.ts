import { afterEach, vi } from 'vitest';
import {
  PasskeyCancelled,
  PasskeyExists,
  assertionToJson,
  attestationToJson,
  browserPasskeyDevice,
  creationOptionsFromJson,
  fakePasskeyDevice,
  requestOptionsFromJson,
} from './passkey-device';

const bytes = (...values: number[]) => new Uint8Array(values).buffer;

describe('passkey JSON', () => {
  it('turns the base64url of core’s options into bytes for the browser', () => {
    const options = requestOptionsFromJson({
      challenge: 'AQID_-8',
      rpId: 'app.example.com',
      userVerification: 'required',
      allowCredentials: [{ id: 'BAUG', type: 'public-key' }],
    });
    expect([...new Uint8Array(options.challenge as ArrayBuffer)]).toEqual([
      1, 2, 3, 255, 239,
    ]);
    expect(options.rpId).toBe('app.example.com');
    expect([
      ...new Uint8Array(options.allowCredentials?.[0]?.id as ArrayBuffer),
    ]).toEqual([4, 5, 6]);
  });

  it('turns the browser’s answer into the JSON core checks', () => {
    const credential = {
      id: 'BAUG',
      rawId: bytes(4, 5, 6),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      getClientExtensionResults: () => ({}),
      response: {
        clientDataJSON: bytes(123, 125),
        authenticatorData: bytes(1),
        signature: bytes(255, 254),
        userHandle: null,
      },
    } as unknown as PublicKeyCredential;
    expect(assertionToJson(credential)).toEqual({
      id: 'BAUG',
      rawId: 'BAUG',
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: 'e30',
        authenticatorData: 'AQ',
        signature: '__4',
        userHandle: undefined,
      },
    });
  });
});

describe('the passkey devices', () => {
  it('says the browser has none where WebAuthn is missing, as in jsdom', () => {
    expect(browserPasskeyDevice().available).toBe(false);
  });

  it('fakes a person who signs, or who closes the prompt', async () => {
    await expect(fakePasskeyDevice('key-1').sign({})).resolves.toMatchObject({
      id: 'key-1',
    });
    await expect(fakePasskeyDevice().sign({})).rejects.toBeInstanceOf(
      PasskeyCancelled,
    );
  });
});

describe('making a passkey (ADR 0085)', () => {
  const created = {
    id: 'BAUG',
    rawId: bytes(4, 5, 6),
    type: 'public-key',
    authenticatorAttachment: 'platform',
    getClientExtensionResults: () => ({ credProps: { rk: true } }),
    response: {
      clientDataJSON: bytes(123, 125),
      attestationObject: bytes(163, 99),
      getTransports: () => ['internal', 'hybrid'],
    },
  } as unknown as PublicKeyCredential;

  /** A browser with WebAuthn, whose create() does what it is given. */
  const browser = (create: () => Promise<unknown>) => {
    vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {
      // Only its presence is checked.
    });
    vi.stubGlobal('navigator', {
      credentials: { get: vi.fn(), create: vi.fn(create) },
    });
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('turns core’s registration options into bytes for the browser', () => {
    const options = creationOptionsFromJson({
      challenge: 'AQID',
      rp: { id: 'app.example.com', name: 'HK' },
      user: { id: 'BAUG', name: 'ada@example.com', displayName: 'Ada' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      excludeCredentials: [{ id: 'BwgJ', type: 'public-key' }],
    });
    expect([...new Uint8Array(options.challenge as ArrayBuffer)]).toEqual([
      1, 2, 3,
    ]);
    expect([...new Uint8Array(options.user.id as ArrayBuffer)]).toEqual([
      4, 5, 6,
    ]);
    expect(options.user.name).toBe('ada@example.com');
    expect([
      ...new Uint8Array(options.excludeCredentials?.[0]?.id as ArrayBuffer),
    ]).toEqual([7, 8, 9]);
  });

  it('turns what the browser made into the JSON core checks', () => {
    expect(attestationToJson(created)).toEqual({
      id: 'BAUG',
      rawId: 'BAUG',
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: { credProps: { rk: true } },
      response: {
        clientDataJSON: 'e30',
        attestationObject: 'o2M',
        transports: ['internal', 'hybrid'],
      },
    });
  });

  const options = {
    challenge: 'AQID',
    user: { id: 'BAUG', name: 'ada@example.com', displayName: 'Ada' },
  };

  it('asks the browser to make one, and answers with it', async () => {
    browser(async () => created);
    await expect(
      browserPasskeyDevice().register(options),
    ).resolves.toMatchObject({
      id: 'BAUG',
      response: { attestationObject: 'o2M' },
    });
  });

  it('says the prompt was closed, and that the device already has one', async () => {
    browser(async () => {
      throw new DOMException('closed', 'NotAllowedError');
    });
    await expect(
      browserPasskeyDevice().register(options),
    ).rejects.toBeInstanceOf(PasskeyCancelled);
    browser(async () => {
      throw new DOMException('exists', 'InvalidStateError');
    });
    await expect(
      browserPasskeyDevice().register(options),
    ).rejects.toBeInstanceOf(PasskeyExists);
    browser(async () => null);
    await expect(
      browserPasskeyDevice().register(options),
    ).rejects.toBeInstanceOf(PasskeyCancelled);
  });

  it('fakes a person who makes one, or who closes the prompt', async () => {
    await expect(
      fakePasskeyDevice('key-1').register({}),
    ).resolves.toMatchObject({ id: 'key-1' });
    await expect(fakePasskeyDevice().register({})).rejects.toBeInstanceOf(
      PasskeyCancelled,
    );
  });
});
