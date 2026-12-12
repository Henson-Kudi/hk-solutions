import type { CoreStepUpAction } from '@hk/contracts/core-api';
import { maySetUpWithoutStepUp } from '@hk/core/identity/domain';
import type { StepUpChecking } from '@hk/platform/internal-auth';
import type { Clock } from '@hk/platform/universal';

/** The two that give a person their first strong factor, and no other. */
const FIRST_FACTOR: ReadonlySet<string> = new Set<CoreStepUpAction>([
  'core.passkeys.add',
  'core.authenticator.turn_on',
]);

/**
 * When core runs an action without a step-up (ADR 0094, ADR 0095): a
 * setup-only session, within ten minutes of signing in, adding a passkey or
 * turning the authenticator on. The sign-in has just proved the password or
 * a code. Once the person has one, the session is setup-only no more, and
 * the next one needs a step-up.
 */
export const waivesStepUp =
  (clock: Clock): NonNullable<StepUpChecking['waive']> =>
  (person, action) =>
    person.setupOnly &&
    FIRST_FACTOR.has(action) &&
    maySetUpWithoutStepUp(person.signedInAt, clock.now().toISOString());
