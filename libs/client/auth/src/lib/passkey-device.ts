/**
 * The device's side of a passkey sign-in (ADR 0018, ADR 0085): it takes the
 * options core sent, asks the person (fingerprint, face, PIN), and answers
 * with the signed response, as JSON for core to check. The browser's own
 * API sits behind it, so the screens can be tested with a fake, and the
 * desktop and mobile apps can give their own.
 */
export interface PasskeyDevice {
  /** False where the browser or app has no passkeys: the button is hidden. */
  readonly available: boolean;
  /**
   * Rejects with a PasskeyCancelled when the person closed the prompt or
   * the device had no passkey for this site.
   */
  sign(
    options: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>>;
  /**
   * Makes a new passkey from core's registration options (ADR 0085), and
   * answers with what the device made, as JSON for core to check. Rejects
   * with a PasskeyCancelled when the person closed the prompt, and with a
   * PasskeyExists when this device already holds one for the account.
   */
  register(
    options: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>>;
}

/** The device already holds a passkey for this account (excludeCredentials). */
export class PasskeyExists extends Error {
  constructor() {
    super('This device already has a passkey for the account');
    this.name = 'PasskeyExists';
  }
}

/** The person closed the prompt, or the device held no passkey to offer. */
export class PasskeyCancelled extends Error {
  constructor() {
    super('The passkey prompt was closed');
    this.name = 'PasskeyCancelled';
  }
}

const toBase64Url = (buffer: ArrayBuffer): string => {
  let text = '';
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromBase64Url = (value: string): ArrayBuffer => {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const text = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1)
    bytes[index] = text.charCodeAt(index);
  return bytes.buffer;
};

interface JsonDescriptor {
  readonly id: string;
  readonly type: PublicKeyCredentialType;
  readonly transports?: AuthenticatorTransport[];
}

/** The options as JSON (base64url strings) into what the browser takes. */
export function requestOptionsFromJson(
  options: Readonly<Record<string, unknown>>,
): PublicKeyCredentialRequestOptions {
  const allow = options['allowCredentials'] as JsonDescriptor[] | undefined;
  return {
    ...(options as unknown as PublicKeyCredentialRequestOptions),
    challenge: fromBase64Url(String(options['challenge'])),
    ...(allow && {
      allowCredentials: allow.map((descriptor) => ({
        ...descriptor,
        id: fromBase64Url(descriptor.id),
      })),
    }),
  };
}

/** Registration options as JSON (base64url strings) into what the browser takes. */
export function creationOptionsFromJson(
  options: Readonly<Record<string, unknown>>,
): PublicKeyCredentialCreationOptions {
  const user = options['user'] as {
    id: string;
    name: string;
    displayName: string;
  };
  const exclude = options['excludeCredentials'] as JsonDescriptor[] | undefined;
  return {
    ...(options as unknown as PublicKeyCredentialCreationOptions),
    challenge: fromBase64Url(String(options['challenge'])),
    user: { ...user, id: fromBase64Url(user.id) },
    ...(exclude && {
      excludeCredentials: exclude.map((descriptor) => ({
        ...descriptor,
        id: fromBase64Url(descriptor.id),
      })),
    }),
  };
}

/** What the browser made, as JSON, in the shape core's checker reads. */
export function attestationToJson(
  credential: PublicKeyCredential,
): Record<string, unknown> {
  const response = credential.response as AuthenticatorAttestationResponse;
  const transports =
    typeof response.getTransports === 'function'
      ? response.getTransports()
      : undefined;
  return {
    id: credential.id,
    rawId: toBase64Url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
    clientExtensionResults: credential.getClientExtensionResults(),
    response: {
      clientDataJSON: toBase64Url(response.clientDataJSON),
      attestationObject: toBase64Url(response.attestationObject),
      ...(transports ? { transports } : {}),
    },
  };
}

/** The browser's answer as JSON, in the shape core's checker reads. */
export function assertionToJson(
  credential: PublicKeyCredential,
): Record<string, unknown> {
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    id: credential.id,
    rawId: toBase64Url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
    clientExtensionResults: credential.getClientExtensionResults(),
    response: {
      clientDataJSON: toBase64Url(response.clientDataJSON),
      authenticatorData: toBase64Url(response.authenticatorData),
      signature: toBase64Url(response.signature),
      userHandle: response.userHandle
        ? toBase64Url(response.userHandle)
        : undefined,
    },
  };
}

/** The browser's passkeys (WebAuthn), on the web. */
export function browserPasskeyDevice(): PasskeyDevice {
  const available =
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential === 'function' &&
    typeof navigator.credentials?.get === 'function';
  const closed = (error: unknown): boolean =>
    error instanceof DOMException &&
    (error.name === 'NotAllowedError' || error.name === 'AbortError');
  return {
    available,
    async register(options) {
      let credential: Credential | null;
      try {
        credential = await navigator.credentials.create({
          publicKey: creationOptionsFromJson(options),
        });
      } catch (error) {
        // This device already holds one of the account's passkeys.
        if (error instanceof DOMException && error.name === 'InvalidStateError')
          throw new PasskeyExists();
        if (closed(error)) throw new PasskeyCancelled();
        throw error;
      }
      if (credential === null) throw new PasskeyCancelled();
      return attestationToJson(credential as PublicKeyCredential);
    },
    async sign(options) {
      let credential: Credential | null;
      try {
        credential = await navigator.credentials.get({
          publicKey: requestOptionsFromJson(options),
        });
      } catch (error) {
        // Closed, timed out, or no passkey for this site: the browser will
        // not say which, on purpose.
        if (
          error instanceof DOMException &&
          (error.name === 'NotAllowedError' || error.name === 'AbortError')
        )
          throw new PasskeyCancelled();
        throw error;
      }
      if (credential === null) throw new PasskeyCancelled();
      return assertionToJson(credential as PublicKeyCredential);
    },
  };
}

/**
 * A device for tests and stories. It answers with the passkey id given
 * (FakeAuth finds the account by it), or, with none, as a person who closed
 * the prompt.
 */
export function fakePasskeyDevice(passkeyId?: string): PasskeyDevice {
  return {
    available: true,
    async register() {
      if (passkeyId === undefined) throw new PasskeyCancelled();
      return {
        id: passkeyId,
        rawId: passkeyId,
        type: 'public-key',
        response: { clientDataJSON: 'e30', attestationObject: 'o2M' },
      };
    },
    async sign() {
      if (passkeyId === undefined) throw new PasskeyCancelled();
      return {
        id: passkeyId,
        rawId: passkeyId,
        type: 'public-key',
        response: {},
      };
    },
  };
}
