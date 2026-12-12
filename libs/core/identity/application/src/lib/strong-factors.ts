import {
  IDENTITY_ERRORS,
  isSetupOnly,
  type StrongFactorFacts,
} from '@hk/core/identity/domain';
import type { Clock } from '@hk/platform/universal';
import type {
  AccessUnitOfWork,
  AuthenticatorRepository,
  IdentityUnitOfWork,
  MemberSessions,
  MembershipDirectory,
  PasskeyRepository,
  SessionRepository,
} from './ports';
import { identityFailure } from './otp-flow';

/** Their last passkey or authenticator: refused, add another first (ADR 0094). */
export const lastStrongFactor = () =>
  identityFailure(
    IDENTITY_ERRORS.STRONG_FACTOR_LAST,
    'You must keep a passkey or the authenticator app. Add another before removing this one.',
    undefined,
    'conflict',
  );

/** A setup-only session, asking for anything but the setup (ADR 0094). */
export const strongFactorRequired = () =>
  identityFailure(
    IDENTITY_ERRORS.STRONG_FACTOR_REQUIRED,
    'Set up a passkey or the authenticator app first.',
    undefined,
    'forbidden',
  );

/** What is known about a person's strong factors, and how many passkeys. */
export type StrongFactorCount = StrongFactorFacts & { passkeys: number };

/**
 * Asks whether a person must have a passkey or the authenticator app, and
 * whether they do (ADR 0094). Every unit of work it needs it opens itself,
 * one after the other: call it outside any.
 */
export interface StrongFactors extends MemberSessions {
  factsFor(userId: string): Promise<StrongFactorCount>;
  /** Must the person have a passkey or the authenticator? */
  isRequired(userId: string): Promise<boolean>;
  /**
   * The person's passkeys and whether the authenticator is on. The one
   * method here that opens no unit of work: call it inside the identity
   * unit of work of the change it guards.
   */
  heldNow(
    userId: string,
  ): Promise<{ passkeyIds: string[]; hasAuthenticator: boolean }>;
  /** True while the person may only set one up or sign out. */
  isSetupOnly(userId: string): Promise<boolean>;
}

export interface StrongFactorsOptions {
  /** The identity tables: passkeys, authenticators, sessions. */
  unitOfWork: IdentityUnitOfWork;
  /** The access directory, read outside any business. */
  accessUnitOfWork: Pick<AccessUnitOfWork, 'system'>;
  directory: Pick<MembershipDirectory, 'requiresStrongFactor'>;
  passkeys: Pick<PasskeyRepository, 'listForUser'>;
  authenticators: Pick<AuthenticatorRepository, 'find'>;
  sessions: Pick<SessionRepository, 'revokeAllForUser'>;
  clock: Clock;
  /** Told of sessions that could not be ended. It must not throw. */
  onFailure: (fields: { userId: string; reason: string }) => void;
}

export const createStrongFactors = (
  options: StrongFactorsOptions,
): StrongFactors => {
  const {
    unitOfWork,
    accessUnitOfWork,
    directory,
    passkeys,
    authenticators,
    sessions,
    clock,
    onFailure,
  } = options;

  const factsFor: StrongFactors['factsFor'] = async (userId) => {
    const required = await accessUnitOfWork.system(() =>
      directory.requiresStrongFactor(userId),
    );
    const held = await unitOfWork.run(async () => ({
      passkeys: (await passkeys.listForUser(userId)).length,
      authenticator: await authenticators.find(userId),
    }));
    return {
      required,
      passkeys: held.passkeys,
      hasPasskey: held.passkeys > 0,
      hasAuthenticator: held.authenticator?.status === 'active',
    };
  };

  const endFor = async (
    userId: string,
    reason: 'role_changed' | 'strong_factor_required',
  ): Promise<void> => {
    try {
      await unitOfWork.run(() =>
        sessions.revokeAllForUser(userId, clock.now().toISOString(), reason),
      );
    } catch {
      onFailure({ userId, reason });
    }
  };

  return {
    factsFor,
    isRequired: (userId) =>
      accessUnitOfWork.system(() => directory.requiresStrongFactor(userId)),
    heldNow: async (userId) => ({
      passkeyIds: (await passkeys.listForUser(userId)).map(
        (passkey) => passkey.id,
      ),
      hasAuthenticator:
        (await authenticators.find(userId))?.status === 'active',
    }),
    isSetupOnly: async (userId) => isSetupOnly(await factsFor(userId)),
    endAll: async (userIds) => {
      for (const userId of new Set(userIds)) {
        await endFor(userId, 'role_changed');
      }
    },
    endWhereNoStrongFactor: async (userIds) => {
      for (const userId of new Set(userIds)) {
        let facts: StrongFactorCount;
        try {
          facts = await factsFor(userId);
        } catch {
          onFailure({ userId, reason: 'strong_factor_required' });
          continue;
        }
        if (!facts.hasPasskey && !facts.hasAuthenticator) {
          await endFor(userId, 'strong_factor_required');
        }
      }
    },
  };
};
