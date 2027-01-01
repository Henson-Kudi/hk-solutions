import {
  PasskeyCancelled,
  assertionToJson,
  browserPasskeyDevice,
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
