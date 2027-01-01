import {
  STEP_UP_REFUSALS,
  type AuthenticatorStatus,
  type PasskeySummary,
  type StepUpFactor,
} from '@hk/contracts/core-api';
import { ApiProblem } from '../errors';
import type { ActionAuth, SecurityPort } from './security-port';

/** What FakeSecurity takes as the person's password, for a step-up. */
export const FAKE_PASSWORD = 'Fake-password-1'; // gitleaks:allow (made up for the tests)
/** The code FakeSecurity sends for a step-up. */
export const FAKE_STEP_UP_CODE = '424242';
/** The code FakeSecurity's authenticator app shows. */
export const FAKE_AUTHENTICATOR_CODE = '135790';

export interface FakeSecurityOptions {
  /** Actions refused with STEP_UP_REQUIRED until proved, as for a new owner. */
  readonly stepUpRequired?: boolean;
  /** How the step-up is proved. password_and_code by default. */
  readonly factor?: StepUpFactor;
  /** False: every passkey route answers IDENTITY_PASSKEYS_OFF (404). */
  readonly passkeysOn?: boolean;
  /** The moment every answer is stamped with. */
  readonly now?: string;
}

const refuse = (
  status: number,
  code: string,
  details?: Record<string, unknown>,
): never => {
  throw new ApiProblem({ status, code, ...(details ? { details } : {}) });
};

const ID = (n: number) =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

/**
 * Core's sign-in security for the screens' tests and stories, in memory.
 * It refuses as core does: the action until a step-up for that very key is
 * proved, a wrong code, an authenticator turned on before it was checked.
 */
export class FakeSecurity implements SecurityPort {
  /** The methods called, in order: what a test checks was asked. */
  readonly calls: (keyof SecurityPort)[] = [];
  readonly passkeyList: PasskeySummary[] = [];
  private authenticator: 'off' | 'prepared' | 'checked' | 'on' = 'off';
  private next = 1;
  /** Step-ups started, by id: the key they are for, and whether proved. */
  private readonly stepUps = new Map<string, { key: string; action: string }>();
  /** Tokens given, and the key each one is for. */
  private readonly tokens = new Map<string, string>();
  private readonly now: string;

  constructor(private readonly options: FakeSecurityOptions = {}) {
    this.now = options.now ?? '2027-01-01T09:00:00.000Z';
  }

  private allowed(action: string, auth: ActionAuth): void {
    if (!this.options.stepUpRequired) return;
    const token = auth.stepUpToken;
    if (token === undefined) {
      refuse(403, STEP_UP_REFUSALS.REQUIRED, { action });
    } else if (this.tokens.get(token) !== auth.idempotencyKey) {
      refuse(403, STEP_UP_REFUSALS.INVALID, { action });
    }
  }

  private passkeysOn(): void {
    if (this.options.passkeysOn === false) {
      refuse(404, 'IDENTITY_PASSKEYS_OFF');
    }
  }

  async passkeys() {
    this.calls.push('passkeys');
    this.passkeysOn();
    return { passkeys: [...this.passkeyList] };
  }

  async passkeyRegistrationOptions() {
    this.calls.push('passkeyRegistrationOptions');
    this.passkeysOn();
    return {
      challengeId: ID(0xc000 + this.next++),
      options: { challenge: 'ZmFrZS1jaGFsbGVuZ2U', rp: { name: 'HK' } },
      expiresAt: '2027-01-01T09:05:00.000Z',
    };
  }

  async addPasskey(
    request: Parameters<SecurityPort['addPasskey']>[0],
    auth: ActionAuth,
  ) {
    this.calls.push('addPasskey');
    this.passkeysOn();
    this.allowed('core.passkeys.add', auth);
    const passkey: PasskeySummary = {
      id: ID(0xd000 + this.next++),
      name: request.name ?? 'This device',
      createdAt: this.now,
      lastUsedAt: null,
      multiDevice: true,
      backedUp: true,
    };
    this.passkeyList.push(passkey);
    return passkey;
  }

  private status(): AuthenticatorStatus {
    const on = this.authenticator === 'on';
    return {
      on,
      since: on ? this.now : null,
      backupCodesLeft: on ? 10 : 0,
      fewBackupCodesLeft: false,
    };
  }

  async authenticatorStatus() {
    this.calls.push('authenticatorStatus');
    return this.status();
  }

  async setUpAuthenticator() {
    this.calls.push('setUpAuthenticator');
    if (this.authenticator === 'on')
      refuse(409, 'IDENTITY_AUTHENTICATOR_EXISTS');
    this.authenticator = 'prepared';
    return {
      secret: 'JBSWY3DPEHPK3PXP',
      uri: 'otpauth://totp/HK:ada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=HK',
      backupCodes: Array.from(
        { length: 10 },
        (_, index) => `fake-${String(index + 1).padStart(4, '0')}`,
      ),
      expiresAt: '2027-01-01T09:15:00.000Z',
    };
  }

  async checkAuthenticator(request: { code: string }) {
    this.calls.push('checkAuthenticator');
    if (this.authenticator === 'off') {
      refuse(409, 'IDENTITY_AUTHENTICATOR_NOT_PREPARED');
    }
    if (request.code !== FAKE_AUTHENTICATOR_CODE) {
      refuse(422, 'IDENTITY_AUTHENTICATOR_CODE_INVALID');
    }
    if (this.authenticator === 'prepared') this.authenticator = 'checked';
  }

  async turnOnAuthenticator(auth: ActionAuth) {
    this.calls.push('turnOnAuthenticator');
    if (this.authenticator !== 'checked') {
      refuse(409, 'IDENTITY_AUTHENTICATOR_NOT_CHECKED');
    }
    this.allowed('core.authenticator.turn_on', auth);
    this.authenticator = 'on';
    return this.status();
  }

  async startStepUp(request: Parameters<SecurityPort['startStepUp']>[0]) {
    this.calls.push('startStepUp');
    const stepUpId = ID(0xe000 + this.next++);
    this.stepUps.set(stepUpId, {
      key: request.idempotencyKey,
      action: request.action,
    });
    const factor = this.options.factor ?? 'password_and_code';
    const sendsCode = factor === 'password_and_code' || factor === 'code';
    return {
      stepUpId,
      action: request.action,
      summary:
        request.action === 'core.passkeys.add'
          ? 'Add a passkey to your account'
          : 'Turn on the authenticator app',
      factor,
      passkey: factor === 'passkey' ? { challenge: 'ZmFrZQ' } : null,
      codeSent: sendsCode
        ? {
            kind: 'phone' as const,
            destination: '+237 6•• ••• •90',
            channel: 'sms' as const,
            expiresAt: '2027-01-01T09:10:00.000Z',
          }
        : null,
      expiresAt: '2027-01-01T09:10:00.000Z',
    };
  }

  async verifyStepUp(
    stepUpId: string,
    request: Parameters<SecurityPort['verifyStepUp']>[1],
  ) {
    this.calls.push('verifyStepUp');
    const started = this.stepUps.get(stepUpId);
    if (!started) refuse(409, 'IDENTITY_STEP_UP_EXPIRED');
    const proved =
      request.factor === 'password_and_code'
        ? request.password === FAKE_PASSWORD &&
          request.code === FAKE_STEP_UP_CODE
        : request.factor === 'code'
          ? request.code === FAKE_STEP_UP_CODE
          : request.factor === 'authenticator'
            ? request.code === FAKE_AUTHENTICATOR_CODE
            : true;
    if (!proved) refuse(422, 'IDENTITY_STEP_UP_PROOF_INVALID');
    const token = `fake-step-up-${stepUpId}`;
    this.tokens.set(token, (started as { key: string }).key);
    this.stepUps.delete(stepUpId);
    return { token, expiresAt: '2027-01-01T09:12:00.000Z' };
  }
}
