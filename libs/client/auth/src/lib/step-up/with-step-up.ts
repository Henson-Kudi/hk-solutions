import type { ActionAuth, SecurityPort } from '@hk/client/data-client';
import { problemOf } from '@hk/client/forms';
import {
  STEP_UP_REFUSALS,
  type StartStepUpRequest,
  type StepUpStarted,
} from '@hk/contracts/core-api';

/** The person closed "Confirm it's you": the action was not done. */
export class StepUpCancelled extends Error {
  constructor() {
    super('The step-up was closed');
    this.name = 'StepUpCancelled';
  }
}

/** An action that may need a step-up, as core will check it (ADR 0086). */
export interface StepUpAction {
  /** Its name in CORE_STEP_UP_ACTIONS, such as `core.passkeys.add`. */
  readonly action: string;
  /** The business it is in; left out for one on the account. */
  readonly businessId?: string | null;
  /** The request exactly as it is sent: the step-up is bound to it. */
  readonly request: StartStepUpRequest['request'];
}

export interface WithStepUpOptions {
  readonly security: Pick<SecurityPort, 'startStepUp'>;
  /**
   * Asks the person to prove it is them: the token once proved, or null
   * when they closed it. The web shows the StepUpDialog.
   */
  readonly confirm: (started: StepUpStarted) => Promise<string | null>;
  /** Makes the Idempotency-Key; a random UUID when left out. */
  readonly newKey?: () => string;
}

const needsStepUp = (thrown: unknown): boolean =>
  problemOf(thrown)?.code === STEP_UP_REFUSALS.REQUIRED;

/**
 * Sends an action, and when core answers that it needs a step-up, proves
 * it is the person and sends it once more, with the same key and the
 * token. Nothing is asked when core waives it, as in a setup-only session
 * (ADR 0095). Rejects with a StepUpCancelled when the person closes it;
 * every other refusal goes to the caller as it came.
 */
export async function withStepUp<T>(
  action: StepUpAction,
  send: (auth: ActionAuth) => Promise<T>,
  options: WithStepUpOptions,
): Promise<T> {
  const newKey = options.newKey ?? (() => globalThis.crypto.randomUUID());
  const idempotencyKey = newKey();
  try {
    return await send({ idempotencyKey });
  } catch (thrown) {
    if (!needsStepUp(thrown)) throw thrown;
  }
  const started = await options.security.startStepUp({
    action: action.action,
    ...(action.businessId === undefined
      ? {}
      : { businessId: action.businessId }),
    idempotencyKey,
    request: action.request,
  });
  const token = await options.confirm(started);
  if (token === null) throw new StepUpCancelled();
  return send({ idempotencyKey, stepUpToken: token });
}
