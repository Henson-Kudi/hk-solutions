import {
  CORE_ME_ROUTES,
  authenticatorStatus,
  myPasskeys,
  passkeyCeremony,
  passkeySummary,
  preparedAuthenticator,
  stepUpGranted,
  stepUpStarted,
  type AddPasskeyRequest,
  type AuthenticatorStatus,
  type CheckAuthenticatorRequest,
  type MyPasskeys,
  type PasskeyCeremony,
  type PasskeySummary,
  type PreparedAuthenticator,
  type StartStepUpRequest,
  type StepUpGranted,
  type StepUpStarted,
  type VerifyStepUpRequest,
} from '@hk/contracts/core-api';
import type { ApiClient } from '../api-client';

/**
 * How a write that may need a step-up is sent (ADR 0086): with the key it
 * was first sent with, and the token once the person has proved it is
 * them. The step-up is bound to that key and to the request's body, so the
 * request is sent again exactly as it was.
 */
export interface ActionAuth {
  readonly idempotencyKey: string;
  readonly stepUpToken?: string;
}

/**
 * What the apps ask of core about the person's own sign-in security: their
 * passkeys, the authenticator app, and proving it is them before an action
 * that needs it (ADR 0086, ADR 0087, ADR 0094, ADR 0095). Every route here
 * is open to a setup-only session.
 *
 * Each method rejects with an ApiProblem when refused, and with an
 * ApiUnreachable when no answer came.
 */
export interface SecurityPort {
  /** The person's passkeys. */
  passkeys(signal?: AbortSignal): Promise<MyPasskeys>;
  /** What the device needs to make a passkey. Rejects with IDENTITY_PASSKEYS_OFF (404) where passkeys are off. */
  passkeyRegistrationOptions(): Promise<PasskeyCeremony>;
  /** Adds the passkey the device made. May need a step-up: `core.passkeys.add`. */
  addPasskey(
    request: AddPasskeyRequest,
    auth: ActionAuth,
  ): Promise<PasskeySummary>;

  /** Whether the authenticator app is on. */
  authenticatorStatus(signal?: AbortSignal): Promise<AuthenticatorStatus>;
  /** A new secret and backup codes, shown once. Nothing is on yet. */
  setUpAuthenticator(): Promise<PreparedAuthenticator>;
  /** Checks a code from the app against the prepared secret. */
  checkAuthenticator(request: CheckAuthenticatorRequest): Promise<void>;
  /** Turns the checked authenticator on. May need a step-up: `core.authenticator.turn_on`. */
  turnOnAuthenticator(auth: ActionAuth): Promise<AuthenticatorStatus>;

  /** Starts proving it is the person, for one request of one action. */
  startStepUp(request: StartStepUpRequest): Promise<StepUpStarted>;
  /** Proves it, and gets the token the request is sent again with. */
  verifyStepUp(
    stepUpId: string,
    request: VerifyStepUpRequest,
  ): Promise<StepUpGranted>;
}

/** The port over the gateway, for the web. */
export function httpSecurity(client: ApiClient): SecurityPort {
  const authOf = (auth: ActionAuth) => ({
    idempotencyKey: auth.idempotencyKey,
    ...(auth.stepUpToken === undefined
      ? {}
      : { stepUpToken: auth.stepUpToken }),
  });
  return {
    passkeys: (signal) =>
      client.call(
        { method: 'GET', path: CORE_ME_ROUTES.passkeys, signal },
        myPasskeys,
      ),
    passkeyRegistrationOptions: () =>
      client.call(
        { method: 'POST', path: CORE_ME_ROUTES.passkeyRegistrationOptions },
        passkeyCeremony,
      ),
    addPasskey: (request, auth) =>
      client.call(
        { method: 'POST', path: CORE_ME_ROUTES.passkeys, body: request },
        passkeySummary,
        authOf(auth),
      ),
    authenticatorStatus: (signal) =>
      client.call(
        { method: 'GET', path: CORE_ME_ROUTES.authenticator, signal },
        authenticatorStatus,
      ),
    setUpAuthenticator: () =>
      client.call(
        { method: 'POST', path: CORE_ME_ROUTES.authenticatorSetup },
        preparedAuthenticator,
      ),
    checkAuthenticator: (request) =>
      client.call({
        method: 'POST',
        path: CORE_ME_ROUTES.authenticatorCheck,
        body: request,
      }),
    turnOnAuthenticator: (auth) =>
      client.call(
        { method: 'POST', path: CORE_ME_ROUTES.authenticator },
        authenticatorStatus,
        authOf(auth),
      ),
    startStepUp: (request) =>
      client.call(
        { method: 'POST', path: CORE_ME_ROUTES.stepUp, body: request },
        stepUpStarted,
      ),
    verifyStepUp: (stepUpId, request) =>
      client.call(
        {
          method: 'POST',
          path: CORE_ME_ROUTES.verifyStepUp.replace(':stepUpId', stepUpId),
          body: request,
        },
        stepUpGranted,
      ),
  };
}
