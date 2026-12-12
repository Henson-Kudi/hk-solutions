import { z } from 'zod';
import { CORE_BILLING_ROUTES } from './billing';
import { CORE_LEDGER_ROUTES, reopenPeriodRequest } from './ledger';
import { CORE_BUSINESS_ROUTES, changeLegalDetailsRequest } from './business';
import { changeIdentifierRequest, codeSent, passkeyResponse } from './identity';
import { CORE_ME_ROUTES, addPasskeyRequest, changePasswordRequest } from './me';
import { CORE_MEMBER_ROUTES, changeMemberRoleRequest } from './members';
import { CORE_ROLE_ROUTES, updateRoleRequest } from './roles';

/**
 * Step-up for sensitive actions (ADR 0086).
 *
 * 1. `POST /me/step-up` (`startStepUpRequest`): the action, and its request
 *    exactly as it will be sent, with its Idempotency-Key. Core answers what
 *    it will do, in words to show (`summary`), and how the person proves it
 *    is them (`factor`): a passkey when they have one, otherwise a code from
 *    their authenticator app or a backup code when it is on (ADR 0087),
 *    otherwise their password and a code, or a code alone when they have no
 *    password.
 * 2. `POST /me/step-up/:stepUpId/verify` (`verifyStepUpRequest`): the proof.
 *    Core answers a token (`stepUpGranted`) that lives two minutes.
 * 3. The action's own request, unchanged, with the token in the
 *    `Step-Up-Token` header and the same Idempotency-Key. Sent again after a
 *    failure, with the same key, the same token still works until it
 *    expires; with another key or another request, it does not.
 */

/** The header the token goes in. */
export const STEP_UP_TOKEN_HEADER = 'Step-Up-Token';

/** The refusals of an action route about its step-up: 403 both. */
export const STEP_UP_REFUSALS = {
  /** No token: start a step-up for the action named in `details.action`. */
  REQUIRED: 'STEP_UP_REQUIRED',
  /** A token for another request, or expired: start again. */
  INVALID: 'STEP_UP_INVALID',
} as const;

/**
 * A request of an action, as the client will send it. An action takes no
 * query: what it acts on is in its path, and what it changes in its body.
 */
export interface StepUpRequestShape {
  params: z.ZodType;
  /** The body, or null for an action that sends none. */
  body: z.ZodType | null;
}

/** An action that needs a step-up, with the route that runs it. */
export interface StepUpActionDefinition {
  /** "core.passkeys.remove". */
  readonly action: string;
  readonly service: string;
  readonly method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly route: string;
  /**
   * "account" for an action on the person's own account, which names no
   * business; "business" for one in a business, which must.
   */
  readonly scope: 'account' | 'business';
  /**
   * For a business action: the permission its route requires. Core refuses
   * to start a step-up for a person who does not hold it, before they prove
   * anything. The route checks it again.
   */
  readonly permission: string | null;
  /** What core checks the request against before anyone proves anything. */
  readonly request: StepUpRequestShape;
}

/**
 * Core's own actions that need a step-up. A product registers its own in its
 * contract. The service refuses to start if its routes and this list differ.
 */
export const CORE_STEP_UP_ACTIONS = [
  {
    // Adding a passkey: a stolen session must not leave a way in (ADR 0087).
    action: 'core.passkeys.add',
    service: 'core',
    method: 'POST',
    route: CORE_ME_ROUTES.passkeys,
    scope: 'account',
    permission: null,
    request: { params: z.strictObject({}), body: addPasskeyRequest },
  },
  {
    action: 'core.passkeys.remove',
    service: 'core',
    method: 'DELETE',
    route: CORE_ME_ROUTES.passkey,
    scope: 'account',
    permission: null,
    request: {
      params: z.strictObject({ passkeyId: z.uuid() }),
      body: null,
    },
  },
  {
    // Turning the authenticator on: a stolen session must not get to
    // choose the second factor (ADR 0087).
    action: 'core.authenticator.turn_on',
    service: 'core',
    method: 'POST',
    route: CORE_ME_ROUTES.authenticator,
    scope: 'account',
    permission: null,
    request: { params: z.strictObject({}), body: null },
  },
  {
    action: 'core.authenticator.remove',
    service: 'core',
    method: 'DELETE',
    route: CORE_ME_ROUTES.authenticator,
    scope: 'account',
    permission: null,
    request: { params: z.strictObject({}), body: null },
  },
  {
    // Setting or changing the password (ADR 0088): the step-up proves the
    // person, so the request carries only the new one.
    action: 'core.password.change',
    service: 'core',
    method: 'PUT',
    route: CORE_ME_ROUTES.password,
    scope: 'account',
    permission: null,
    request: { params: z.strictObject({}), body: changePasswordRequest },
  },
  {
    action: 'core.backup_codes.replace',
    service: 'core',
    method: 'POST',
    route: CORE_ME_ROUTES.backupCodes,
    scope: 'account',
    permission: null,
    request: { params: z.strictObject({}), body: null },
  },
  {
    // Adding or changing the phone number or email (ADR 0087, ADR 0092): a
    // SIM swap's usual first move is to change where the codes go.
    action: 'core.identifier.change',
    service: 'core',
    method: 'PUT',
    route: CORE_ME_ROUTES.identifier,
    scope: 'account',
    permission: null,
    request: { params: z.strictObject({}), body: changeIdentifierRequest },
  },
  {
    // Changing a role: at once, for everyone who holds it (ADR 0096).
    action: 'core.roles.update',
    service: 'core',
    method: 'PATCH',
    route: CORE_ROLE_ROUTES.role,
    scope: 'business',
    permission: 'roles:manage',
    request: {
      params: z.strictObject({ roleId: z.uuid() }),
      body: updateRoleRequest,
    },
  },
  {
    // Giving a member another role (ADR 0097).
    action: 'core.members.change_role',
    service: 'core',
    method: 'PUT',
    route: CORE_MEMBER_ROUTES.role,
    scope: 'business',
    permission: 'members:update',
    request: {
      params: z.strictObject({ memberId: z.uuid() }),
      body: changeMemberRoleRequest,
    },
  },
  {
    action: 'core.members.remove',
    service: 'core',
    method: 'DELETE',
    route: CORE_MEMBER_ROUTES.member,
    scope: 'business',
    permission: 'members:remove',
    request: { params: z.strictObject({ memberId: z.uuid() }), body: null },
  },
  {
    // The legal name, the legal form and the registration numbers: they are
    // printed on invoices and used for tax (ADR 0099).
    action: 'core.business.change_legal_details',
    service: 'core',
    method: 'PATCH',
    route: CORE_BUSINESS_ROUTES.legalDetails,
    scope: 'business',
    permission: 'business:update',
    request: { params: z.strictObject({}), body: changeLegalDetailsRequest },
  },
  {
    // Everyone in the business works in what it ends (ADR 0103).
    action: 'core.billing.cancel_subscription',
    service: 'core',
    method: 'POST',
    route: CORE_BILLING_ROUTES.cancel,
    scope: 'business',
    permission: 'billing:manage',
    request: { params: z.strictObject({}), body: null },
  },
  {
    // What was reported or filed from a closed period can change (ADR 0105).
    action: 'core.periods.reopen',
    service: 'core',
    method: 'POST',
    route: CORE_LEDGER_ROUTES.reopen,
    scope: 'business',
    permission: 'periods:reopen',
    request: {
      params: z.strictObject({ periodId: z.uuid() }),
      body: reopenPeriodRequest,
    },
  },
] as const satisfies readonly StepUpActionDefinition[];

export type CoreStepUpAction = (typeof CORE_STEP_UP_ACTIONS)[number]['action'];

const idempotencyKey = z.string().regex(/^[\x21-\x7e]{1,255}$/);

export const startStepUpRequest = z
  .strictObject({
    action: z.string().min(1).max(100),
    /** The business the action is in; left out for an action on the account. */
    businessId: z.uuid().nullable().optional(),
    /** The key the action's request will carry. */
    idempotencyKey,
    /** The action's request: its path parameters, query and body. */
    request: z.strictObject({
      params: z.record(z.string(), z.string()).default({}),
      query: z.record(z.string(), z.unknown()).default({}),
      body: z.unknown().optional(),
    }),
  })
  .refine(
    (value) => JSON.stringify(value).length <= 65_536,
    'is too large to confirm',
  );
export type StartStepUpRequest = z.infer<typeof startStepUpRequest>;

/** How the person proves it is them, strongest first (ADR 0086, ADR 0087). */
export const stepUpFactor = z.enum([
  'passkey',
  'authenticator',
  'password_and_code',
  'code',
]);
export type StepUpFactor = z.infer<typeof stepUpFactor>;

export const stepUpStarted = z.object({
  stepUpId: z.uuid(),
  action: z.string(),
  /** What will happen, in the person's language. Show this, not your own words. */
  summary: z.string(),
  factor: stepUpFactor,
  /** For a passkey: what goes to navigator.credentials.get(). */
  passkey: z.record(z.string(), z.unknown()).nullable(),
  /** For a code: where it went. */
  codeSent: codeSent.nullable(),
  /** ISO 8601. The proof must come before this. */
  expiresAt: z.string(),
});
export type StepUpStarted = z.infer<typeof stepUpStarted>;

const code = z.string().min(1).max(16);

export const verifyStepUpRequest = z.discriminatedUnion('factor', [
  z.strictObject({ factor: z.literal('passkey'), response: passkeyResponse }),
  /** A code from the authenticator app, or a backup code. */
  z.strictObject({ factor: z.literal('authenticator'), code }),
  z.strictObject({
    factor: z.literal('password_and_code'),
    password: z.string().min(1).max(1024),
    code,
  }),
  z.strictObject({ factor: z.literal('code'), code }),
]);
export type VerifyStepUpRequest = z.infer<typeof verifyStepUpRequest>;

export const stepUpGranted = z.object({
  /** Goes in the Step-Up-Token header of the action's request. */
  token: z.string(),
  /** ISO 8601. Two minutes after it was given. */
  expiresAt: z.string(),
});
export type StepUpGranted = z.infer<typeof stepUpGranted>;
