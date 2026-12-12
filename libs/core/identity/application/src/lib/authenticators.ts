import {
  AUTHENTICATOR_RULES,
  BACKUP_CODE_RULES,
  IDENTITY_ERRORS,
  canSignIn,
  formatBackupCode,
  isAuthenticatorCode,
  isPendingAuthenticatorUsable,
  normalizeBackupCode,
  pendingAuthenticatorExpiry,
  type Authenticator,
  wouldRemoveLastStrongFactor,
} from '@hk/core/identity/domain';
import type { Clock } from '@hk/platform/universal';
import { identityFailure } from './otp-flow';
import type {
  AccountAudit,
  AuthenticatorRepository,
  BackupCodeMaker,
  BackupCodeRepository,
  IdentityUnitOfWork,
  OtpCodec,
  SecretBox,
  TotpEngine,
  UserRepository,
} from './ports';
import { lastStrongFactor, type StrongFactors } from './strong-factors';

/**
 * The authenticator app and backup codes (ADR 0087).
 *
 * Prepare, then commit. `prepare` and `prepareBackupCodes` show secrets once
 * and turn nothing on. `check` proves the app holds the secret. `turnOn`,
 * `remove` and `replaceBackupCodes` are the step-up actions (ADR 0086): they
 * change what protects the account, and show no secret, so that the answer
 * the idempotency layer keeps holds none.
 */
export const AUTHENTICATOR_USE_CASES = {
  status: { name: 'core.identity.authenticator_status', offline: false },
  prepare: { name: 'core.identity.prepare_authenticator', offline: false },
  check: { name: 'core.identity.check_authenticator', offline: false },
  turnOn: { name: 'core.identity.turn_on_authenticator', offline: false },
  remove: { name: 'core.identity.remove_authenticator', offline: false },
  prepareBackupCodes: {
    name: 'core.identity.prepare_backup_codes',
    offline: false,
  },
  replaceBackupCodes: {
    name: 'core.identity.replace_backup_codes',
    offline: false,
  },
} as const;

export interface AuthenticatorStatus {
  on: boolean;
  /** When it was turned on, or null. */
  since: string | null;
  backupCodesLeft: number;
  /** Three or fewer left: the person should make new ones. */
  fewBackupCodesLeft: boolean;
}

/** Shown once, never stored as is. */
export interface PreparedAuthenticator {
  /** The secret, in base32, for typing into the app. */
  secret: string;
  /** The otpauth:// address, for a QR code. */
  uri: string;
  /** "ABCDE-FGHJK", ten of them. */
  backupCodes: string[];
  /** Check and turn it on before this, or prepare again. */
  expiresAt: string;
}

export interface PreparedBackupCodes {
  backupCodes: string[];
  expiresAt: string;
}

export interface Authenticators {
  status(input: { userId: string }): Promise<AuthenticatorStatus>;
  /** A new secret and backup codes, waiting. Refused when one is on. */
  prepare(input: { userId: string }): Promise<PreparedAuthenticator>;
  /** A code from the app, proving it has the prepared secret. */
  check(input: { userId: string; code: string }): Promise<void>;
  /** Step-up action: turns the checked authenticator and its codes on. */
  turnOn(input: { userId: string }): Promise<AuthenticatorStatus>;
  /** Step-up action: removes the authenticator and every backup code. */
  remove(input: { userId: string }): Promise<void>;
  /** New backup codes, waiting. The old ones work until they are replaced. */
  prepareBackupCodes(input: { userId: string }): Promise<PreparedBackupCodes>;
  /** Step-up action: the prepared codes replace the old ones. */
  replaceBackupCodes(input: { userId: string }): Promise<AuthenticatorStatus>;
  /** Whether it is on: then a step-up must use it (ADR 0086). */
  hasAuthenticator(input: { userId: string }): Promise<boolean>;
  /**
   * Whether the code proves it is the person: an app code not used before,
   * or a backup code, which is used up. For step-up and, later, sign-in.
   */
  prove(input: { userId: string; code: string }): Promise<boolean>;
}

export interface AuthenticatorsOptions {
  users: UserRepository;
  authenticators: AuthenticatorRepository;
  backupCodes: BackupCodeRepository;
  unitOfWork: IdentityUnitOfWork;
  totp: TotpEngine;
  secretBox: SecretBox;
  makeBackupCode: BackupCodeMaker;
  /** Keys the backup codes' hashes: a copied table is no use. */
  otpCodec: OtpCodec;
  clock: Clock;
  /** The issuer the app shows: "HK". */
  appName: string;
  audit?: AccountAudit;
  /**
   * Who must have a passkey or the authenticator: their last one cannot be
   * removed (ADR 0094).
   */
  strongFactors: Pick<StrongFactors, 'isRequired' | 'heldNow'>;
}

const notPrepared = () =>
  identityFailure(
    IDENTITY_ERRORS.AUTHENTICATOR_NOT_PREPARED,
    'Set up the authenticator again: this one is no longer waiting.',
    undefined,
    'conflict',
  );
const notSetUp = () =>
  identityFailure(
    IDENTITY_ERRORS.AUTHENTICATOR_NOT_SET_UP,
    'There is no authenticator on this account.',
    undefined,
    'conflict',
  );

export const createAuthenticators = (
  options: AuthenticatorsOptions,
): Authenticators => {
  const { users, authenticators, backupCodes, unitOfWork, clock } = options;
  const nowIso = (): string => clock.now().toISOString();
  const hashOf = (userId: string, code: string): string =>
    options.otpCodec.hash(code, `backup-code|${userId}`);

  const record = async (
    userId: string,
    action: 'create' | 'update' | 'delete',
    entityType: string,
    details: Record<string, string | number | boolean | null> = {},
  ): Promise<void> => {
    await options.audit?.record(userId, {
      actorUserId: userId,
      action,
      entityType,
      entityId: userId,
      details,
    });
  };

  const statusOf = async (userId: string): Promise<AuthenticatorStatus> => {
    const found = await authenticators.find(userId);
    const on = found?.status === 'active';
    const left = on ? await backupCodes.left(userId) : 0;
    return {
      on,
      since: on ? (found?.confirmedAt ?? null) : null,
      backupCodesLeft: left,
      fewBackupCodesLeft: on && left <= BACKUP_CODE_RULES.fewLeft,
    };
  };

  /** New codes: the hashes to keep, and the codes to show once. */
  const newBackupCodes = (userId: string) => {
    const codes = new Set<string>();
    while (codes.size < BACKUP_CODE_RULES.count) {
      codes.add(options.makeBackupCode());
    }
    return {
      shown: [...codes].map(formatBackupCode),
      hashes: [...codes].map((code) => hashOf(userId, code)),
    };
  };

  const status: Authenticators['status'] = (input) =>
    unitOfWork.run(() => statusOf(input.userId));

  const prepare: Authenticators['prepare'] = async (input) => {
    const now = clock.now();
    const user = await unitOfWork.run(() => users.findById(input.userId));
    if (!user || !canSignIn(user)) {
      throw identityFailure(
        IDENTITY_ERRORS.USER_NOT_FOUND,
        'The account was not found.',
        undefined,
        'not-found',
      );
    }
    const secret = options.totp.newSecret();
    const { shown, hashes } = newBackupCodes(user.id);
    const expiresAt = pendingAuthenticatorExpiry(now);
    await unitOfWork.run(async () => {
      const existing = await authenticators.find(user.id);
      if (existing?.status === 'active') {
        throw identityFailure(
          IDENTITY_ERRORS.AUTHENTICATOR_EXISTS,
          'An authenticator is on already. Remove it to set up another.',
          undefined,
          'conflict',
        );
      }
      await authenticators.save({
        userId: user.id,
        status: 'pending',
        secret: options.secretBox.seal(secret),
        checkedAt: null,
        checks: 0,
        lastStep: null,
        createdAt: now.toISOString(),
        confirmedAt: null,
        expiresAt,
      });
      await backupCodes.prepare(user.id, hashes, now.toISOString());
    });
    // The app lists it as "HK: <name>". Not the phone number or email: the
    // app, and the phone's backups, would keep it.
    return {
      secret,
      uri: options.totp.uri({
        secret,
        issuer: options.appName,
        label: user.name,
      }),
      backupCodes: shown,
      expiresAt,
    };
  };

  const check: Authenticators['check'] = async (input) => {
    const verdict = await unitOfWork.run(async () => {
      const now = clock.now();
      const found = await authenticators.find(input.userId);
      if (!isPendingAuthenticatorUsable(found, now.toISOString())) {
        return { outcome: 'not_prepared' } as const;
      }
      const step = isAuthenticatorCode(input.code)
        ? options.totp.matchStep({
            secret: options.secretBox.open(found.secret),
            code: input.code,
            at: now,
          })
        : null;
      if (step === null) {
        const checks = found.checks + 1;
        await authenticators.save({ ...found, checks });
        return {
          outcome: 'wrong',
          left: AUTHENTICATOR_RULES.maxChecks - checks,
        } as const;
      }
      await authenticators.save({
        ...found,
        checkedAt: now.toISOString(),
        lastStep: step,
      });
      return { outcome: 'right' } as const;
    });
    if (verdict.outcome === 'not_prepared') throw notPrepared();
    if (verdict.outcome === 'wrong') {
      throw identityFailure(
        IDENTITY_ERRORS.AUTHENTICATOR_CODE_INVALID,
        'That code is not right. Check the time on the phone, and try the next one.',
        { checksLeft: Math.max(0, verdict.left) },
      );
    }
  };

  const turnOn: Authenticators['turnOn'] = (input) =>
    unitOfWork.run(async () => {
      const now = nowIso();
      const found = await authenticators.find(input.userId);
      if (!isPendingAuthenticatorUsable(found, now)) throw notPrepared();
      if (found.checkedAt === null) {
        throw identityFailure(
          IDENTITY_ERRORS.AUTHENTICATOR_NOT_CHECKED,
          'Enter a code from the app first, to show it is set up.',
          undefined,
          'conflict',
        );
      }
      const on: Authenticator = {
        ...found,
        status: 'active',
        confirmedAt: now,
        expiresAt: null,
        checks: 0,
      };
      await authenticators.save(on);
      await backupCodes.activate(input.userId);
      await record(input.userId, 'create', 'core.authenticator');
      return statusOf(input.userId);
    });

  const remove: Authenticators['remove'] = async (input) => {
    const required = await options.strongFactors.isRequired(input.userId);
    return unitOfWork.run(async () => {
      const found = await authenticators.find(input.userId);
      if (found?.status !== 'active') throw notSetUp();
      if (required) {
        const held = await options.strongFactors.heldNow(input.userId);
        if (
          wouldRemoveLastStrongFactor(
            {
              required,
              passkeys: held.passkeyIds.length,
              hasPasskey: held.passkeyIds.length > 0,
              hasAuthenticator: held.hasAuthenticator,
            },
            'authenticator',
          )
        ) {
          throw lastStrongFactor();
        }
      }
      await authenticators.remove(input.userId);
      await backupCodes.removeAll(input.userId);
      await record(input.userId, 'delete', 'core.authenticator');
    });
  };

  const prepareBackupCodes: Authenticators['prepareBackupCodes'] = async (
    input,
  ) => {
    const now = clock.now();
    const { shown, hashes } = newBackupCodes(input.userId);
    await unitOfWork.run(async () => {
      const found = await authenticators.find(input.userId);
      if (found?.status !== 'active') throw notSetUp();
      await backupCodes.prepare(input.userId, hashes, now.toISOString());
    });
    return { backupCodes: shown, expiresAt: pendingAuthenticatorExpiry(now) };
  };

  const replaceBackupCodes: Authenticators['replaceBackupCodes'] = (input) =>
    unitOfWork.run(async () => {
      const now = clock.now();
      const found = await authenticators.find(input.userId);
      if (found?.status !== 'active') throw notSetUp();
      const since = await backupCodes.pendingSince(input.userId);
      if (
        since === null ||
        pendingAuthenticatorExpiry(new Date(since)) <= now.toISOString()
      ) {
        throw identityFailure(
          IDENTITY_ERRORS.BACKUP_CODES_NOT_PREPARED,
          'Make new backup codes again: these are no longer waiting.',
          undefined,
          'conflict',
        );
      }
      await backupCodes.activate(input.userId);
      await record(input.userId, 'update', 'core.backup_codes');
      return statusOf(input.userId);
    });

  const hasAuthenticator: Authenticators['hasAuthenticator'] = async (input) =>
    (await unitOfWork.run(() => authenticators.find(input.userId)))?.status ===
    'active';

  const prove: Authenticators['prove'] = (input) =>
    unitOfWork.run(async () => {
      const now = clock.now();
      const found = await authenticators.find(input.userId);
      if (found?.status !== 'active') return false;

      if (isAuthenticatorCode(input.code)) {
        const step = options.totp.matchStep({
          secret: options.secretBox.open(found.secret),
          code: input.code,
          at: now,
        });
        // Each code works once: one for a step already used is refused.
        if (
          step === null ||
          (found.lastStep !== null && step <= found.lastStep)
        ) {
          return false;
        }
        await authenticators.save({ ...found, lastStep: step });
        return true;
      }

      const backup = normalizeBackupCode(input.code);
      if (backup === null) return false;
      const used = await backupCodes.use(
        input.userId,
        hashOf(input.userId, backup),
        now.toISOString(),
      );
      if (used) {
        await record(input.userId, 'update', 'core.backup_codes', {
          used: true,
          left: await backupCodes.left(input.userId),
        });
      }
      return used;
    });

  return {
    status,
    prepare,
    check,
    turnOn,
    remove,
    prepareBackupCodes,
    replaceBackupCodes,
    hasAuthenticator,
    prove,
  };
};
