import type { IncomingMessage, ServerResponse } from 'node:http';
import { runWithTenantContext } from '@hk/platform/db';
import { AppError, permissionDenied } from '@hk/platform/errors';
import { runWithLogContext, type Logger } from '@hk/platform/logger';
import {
  Inject,
  Injectable,
  SetMetadata,
  createParamDecorator,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  IDEMPOTENCY_KEY_HEADER,
  runWithIdempotencyCaller,
  type RequestFingerprint,
} from '@hk/platform/idempotency';
import type { PersonPrincipal, Principal } from './principal';
import {
  STEP_UP_ERRORS,
  STEP_UP_TOKEN_HEADER,
  StepUpError,
  type StepUpAction,
  type StepUpVerifier,
} from './step-up';
import { TokenError, type TokenVerifier } from './tokens';

/** What the middleware learned about the request. Read by the guard and by @CurrentPrincipal(). */
type AuthState =
  | { status: 'anonymous' }
  | { status: 'authenticated'; principal: Principal }
  | { status: 'rejected'; error: TokenError };

/** How the guard checks step-up tokens (ADR 0086), when the service has any. */
export interface StepUpChecking {
  verifier: StepUpVerifier;
  /** The registered actions; those of other services are ignored. */
  actions: readonly StepUpAction[];
  /**
   * The service's keyed request fingerprint (ADR 0089), under the same key
   * core takes it with when it gives the token.
   */
  fingerprint: RequestFingerprint;
  /**
   * May this person run this action without a step-up, now? Asked only
   * when the request carries no step-up token. Without it, never.
   */
  waive?: (person: PersonPrincipal, action: string) => boolean;
}

/** A session that may only set up a strong factor, anywhere else (ADR 0094). */
export const SETUP_ONLY_ERROR = 'IDENTITY_STRONG_FACTOR_REQUIRED';

interface AuthenticatedRequest extends IncomingMessage {
  hkAuth?: AuthState;
  hkStepUp?: StepUpChecking;
  /** The step-up this request was confirmed with, once the guard checked it. */
  hkStepUpId?: string;
  hkLogger?: Logger;
  // As Express fills them in.
  params?: Record<string, unknown>;
  query?: unknown;
  body?: unknown;
  baseUrl?: string;
  route?: { path?: unknown };
}

type Next = (error?: unknown) => void;

const BEARER = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/;

export interface InternalAuthOptions {
  verifier: TokenVerifier;
  logger: Logger;
  /**
   * Checks step-up tokens for routes marked @RequireStepUp (ADR 0086).
   * Without it, such a route is answered 500 and does not run.
   */
  stepUp?: StepUpChecking;
}

/**
 * Verifies the bearer token of every request, and runs the rest of the
 * request as that caller.
 *
 * For a user it starts the tenant context from the token, so everything
 * below, including the database's row-level security, is scoped to the
 * user's business without any handler passing ids around. It also puts the
 * caller on every log line.
 *
 * This middleware never refuses a request itself. It records what it found,
 * and InternalAuthGuard decides, because only a guard knows whether the route
 * is @Public(). It is middleware because the tenant context must wrap the
 * whole request: guards, pipes, interceptors and filters.
 *
 *   app.use(requestContext());
 *   app.use(internalAuth({ verifier, logger }));
 */
export const internalAuth = (options: InternalAuthOptions) => {
  const { verifier, logger } = options;

  return (
    request: AuthenticatedRequest,
    _response: ServerResponse,
    next: Next,
  ) => {
    if (options.stepUp) request.hkStepUp = options.stepUp;
    request.hkLogger = logger;
    const header = request.headers.authorization;
    if (header === undefined) {
      request.hkAuth = { status: 'anonymous' };
      next();
      return;
    }
    const token = BEARER.exec(header)?.[1];

    verifier.verify(token).then(
      (principal) => {
        request.hkAuth = { status: 'authenticated', principal };
        if (principal.kind === 'user') {
          runWithTenantContext(
            {
              tenantId: principal.tenantId,
              businessId: principal.businessId,
              userId: principal.userId,
              ...(principal.branchId === undefined
                ? {}
                : { branchId: principal.branchId }),
            },
            () =>
              runWithLogContext(
                {
                  tenantId: principal.tenantId,
                  businessId: principal.businessId,
                  userId: principal.userId,
                },
                () => next(),
              ),
          );
        } else if (principal.kind === 'person') {
          // A person in no business: no tenant context, so the database's
          // row-level security shows them no business's rows.
          // Its Idempotency-Keys are the person's own (ADR 0123).
          runWithIdempotencyCaller(
            { kind: 'person', id: principal.userId },
            () => runWithLogContext({ userId: principal.userId }, () => next()),
          );
        } else if (principal.kind === 'staff') {
          // HK's staff, in no business: no tenant context either.
          runWithIdempotencyCaller(
            { kind: 'staff', id: principal.staffId },
            () =>
              runWithLogContext({ staffId: principal.staffId }, () => next()),
          );
        } else {
          runWithLogContext({ callerService: principal.service }, () => next());
        }
      },
      (error: unknown) => {
        const rejection =
          error instanceof TokenError
            ? error
            : new TokenError('malformed', error);
        request.hkAuth = { status: 'rejected', error: rejection };
        // The reason goes to the log, never to the caller.
        logger.warn('internal token rejected', { reason: rejection.reason });
        next();
      },
    );
  };
};

export const PUBLIC_METADATA = 'hk:public';
export const REQUIRED_SCOPES_METADATA = 'hk:required-scopes';
export const REQUIRED_PERMISSIONS_METADATA = 'hk:required-permissions';
export const REQUIRED_PERSON_METADATA = 'hk:required-person';
export const REQUIRED_STEP_UP_METADATA = 'hk:required-step-up';
export const ALLOW_SETUP_ONLY_METADATA = 'hk:allow-setup-only';
export const REQUIRED_STAFF_METADATA = 'hk:required-staff';

/**
 * Marks a handler, or a whole controller, that needs no token: health
 * checks, provider webhooks (which authenticate by signature instead).
 */
export const Public = (): MethodDecorator & ClassDecorator =>
  SetMetadata(PUBLIC_METADATA, true);

/**
 * The handler is for other services, and the caller's token must carry every
 * scope listed. A user token is refused.
 */
export const RequireScope = (
  ...scopes: string[]
): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_SCOPES_METADATA, scopes);

/**
 * The handler is for users, and the user must hold every permission listed.
 * A service token is refused.
 */
export const RequirePermission = (
  ...permissions: string[]
): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_PERMISSIONS_METADATA, permissions);

/**
 * The handler is for a person signed in, in no business: their account,
 * their sessions, their list of businesses (ADR 0079). Only a person token
 * reaches it; and a person token reaches nothing else.
 */
export const RequirePerson = (): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_PERSON_METADATA, true);

/**
 * The handler is for HK's staff (ADR 0121), and the staff member must hold
 * every permission listed: "platform:prices:publish". Only a staff token
 * reaches it; and a staff token reaches nothing else. With no permission
 * listed, any member of staff signed in may call it.
 */
export const RequireStaff = (
  ...permissions: string[]
): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_STAFF_METADATA, permissions);

/**
 * A person whose session is setup-only may call the handler too (ADR 0094):
 * it is part of setting up a passkey or the authenticator app, or signs
 * out. On a handler, not a controller: each route is let in by name, and a
 * route added later is closed to such a session until it is.
 */
export const AllowSetupOnly = (): MethodDecorator =>
  SetMetadata(ALLOW_SETUP_ONLY_METADATA, true);

/**
 * The handler runs a sensitive action: the request must carry a step-up
 * token for it (ADR 0086), checked against the person, the session, the
 * business, the action, the request and its Idempotency-Key. The action is
 * registered in the contracts for this route; the handler must also be
 * @Idempotent, which is what makes the token single-use.
 *
 *   @RequireStepUp('core.passkeys.remove')
 *   @Idempotent({ transactions: 'own' })
 */
export const RequireStepUp = (action: string): MethodDecorator =>
  SetMetadata(REQUIRED_STEP_UP_METADATA, action);

/** The route pattern of a request, as the idempotency layer names it. */
const routeOf = (request: AuthenticatedRequest): string =>
  `${request.baseUrl ?? ''}${
    typeof request.route?.path === 'string' ? request.route.path : ''
  }`;

const headerOf = (
  request: AuthenticatedRequest,
  name: string,
): string | undefined => {
  const value = request.headers[name.toLowerCase()];
  return typeof value === 'string' ? value : undefined;
};

/**
 * Checks the step-up token of a request to a route marked @RequireStepUp.
 * Throws the refusal; returns when the token is for exactly this request.
 */
const checkStepUp = async (
  request: AuthenticatedRequest,
  principal: Principal,
  action: string,
): Promise<void> => {
  const checking = request.hkStepUp;
  if (!checking) {
    throw new AppError(
      STEP_UP_ERRORS.NOT_INSTALLED,
      500,
      'This route needs a step-up, and this service cannot check one.',
    );
  }
  const method = (request.method ?? '').toUpperCase();
  const route = routeOf(request);
  const registered = checking.actions.find(
    (entry) =>
      entry.action === action && entry.service === checking.verifier.audience,
  );
  if (
    !registered ||
    registered.method !== method ||
    registered.route !== route
  ) {
    throw new AppError(
      STEP_UP_ERRORS.NOT_REGISTERED,
      500,
      'This route names a step-up action that is not registered for it.',
    );
  }
  // A service acts for nobody: a step-up is a person's. HK's staff have
  // none yet (ADR 0121).
  if (principal.kind === 'service' || principal.kind === 'staff') {
    throw permissionDenied();
  }

  const token = headerOf(request, STEP_UP_TOKEN_HEADER);
  if (token === undefined) {
    if (principal.kind === 'person' && checking.waive?.(principal, action)) {
      request.hkLogger?.info('step-up waived', { action });
      return;
    }
    throw new AppError(
      STEP_UP_ERRORS.REQUIRED,
      403,
      'Confirm this action first.',
      { details: { action } },
    );
  }
  try {
    const grant = await checking.verifier.verify(token);
    const requestHash = checking.fingerprint(`${method} ${route}`, {
      params: request.params ?? {},
      query: request.query ?? {},
      body: request.body ?? null,
    });
    const businessId = principal.kind === 'user' ? principal.businessId : null;
    if (
      grant.userId !== principal.userId ||
      grant.sessionId !== principal.sessionId ||
      grant.businessId !== businessId ||
      grant.action !== action ||
      grant.idempotencyKey !== headerOf(request, IDEMPOTENCY_KEY_HEADER) ||
      grant.requestHash !== requestHash
    ) {
      throw new StepUpError('mismatch');
    }
    request.hkStepUpId = grant.stepUpId;
  } catch (error) {
    const refusal =
      error instanceof StepUpError
        ? error
        : new StepUpError('malformed', error);
    // Why goes to the log, never to the caller; the token never goes anywhere.
    request.hkLogger?.warn('step-up token refused', {
      reason: refusal.reason,
      action,
    });
    throw refusal;
  }
};

/**
 * Decides whether the request may reach its handler. Install it for the
 * whole app:
 *
 *   providers: [{ provide: APP_GUARD, useClass: InternalAuthGuard }]
 *
 * It denies by default. A route is reachable without a valid token only if
 * it is marked @Public().
 *
 * - no token, or a refused one: 401
 * - @RequireScope and the caller is a user, or lacks a scope: 403
 * - @RequirePermission and the caller is a service, or lacks a permission: 403
 * - @RequirePerson and the caller is not a person: 403
 * - a person on any route not marked @RequirePerson: 403
 * - @RequireStaff and the caller is not staff, or lacks a permission: 403
 * - staff on any route not marked @RequireStaff: 403 (ADR 0121)
 * - a person whose session is setup-only, on any route not marked
 *   @AllowSetupOnly: 403 IDENTITY_STRONG_FACTOR_REQUIRED (ADR 0094)
 * - @RequireStepUp and no step-up token: 403 STEP_UP_REQUIRED, unless the
 *   service waives it for this person and action (ADR 0095); a token not
 *   for this very request: 403 STEP_UP_INVALID (ADR 0086)
 */
@Injectable()
export class InternalAuthGuard implements CanActivate {
  // By token, not by type: see findImplicitInjections in @hk/platform/nest.
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_METADATA, targets)) {
      return true;
    }

    const state = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest>().hkAuth;
    if (!state) {
      // Fail closed: without the middleware nobody was authenticated.
      throw new AppError(
        'INTERNAL_AUTH_NOT_INSTALLED',
        500,
        'InternalAuthGuard needs the internalAuth() middleware.',
      );
    }
    if (state.status === 'rejected') {
      throw state.error;
    }
    if (state.status === 'anonymous') {
      throw new TokenError('missing');
    }

    const { principal } = state;
    const forPerson = this.reflector.getAllAndOverride<boolean | undefined>(
      REQUIRED_PERSON_METADATA,
      targets,
    );
    // Both ways: a person token opens only the routes made for it.
    if ((principal.kind === 'person') !== (forPerson === true)) {
      throw permissionDenied();
    }
    const forStaff = this.reflector.getAllAndOverride<string[] | undefined>(
      REQUIRED_STAFF_METADATA,
      targets,
    );
    // Both ways too: a staff token opens only the routes made for staff,
    // and those routes take nothing else (ADR 0121).
    if ((principal.kind === 'staff') !== (forStaff !== undefined)) {
      throw permissionDenied();
    }
    if (
      principal.kind === 'staff' &&
      !(forStaff ?? []).every((permission) =>
        principal.permissions.includes(permission),
      )
    ) {
      throw permissionDenied();
    }
    if (
      principal.kind === 'person' &&
      principal.setupOnly &&
      this.reflector.get<boolean | undefined>(
        ALLOW_SETUP_ONLY_METADATA,
        context.getHandler(),
      ) !== true
    ) {
      throw new AppError(
        SETUP_ONLY_ERROR,
        403,
        'Set up a passkey or the authenticator app first.',
      );
    }
    const scopes = this.reflector.getAllAndOverride<string[] | undefined>(
      REQUIRED_SCOPES_METADATA,
      targets,
    );
    if (scopes) {
      if (
        principal.kind !== 'service' ||
        !scopes.every((scope) => principal.scopes.includes(scope))
      ) {
        throw permissionDenied();
      }
    }
    const permissions = this.reflector.getAllAndOverride<string[] | undefined>(
      REQUIRED_PERMISSIONS_METADATA,
      targets,
    );
    if (permissions) {
      if (
        principal.kind !== 'user' ||
        !permissions.every((permission) =>
          principal.permissions.includes(permission),
        )
      ) {
        throw permissionDenied();
      }
    }
    const stepUp = this.reflector.get<string | undefined>(
      REQUIRED_STEP_UP_METADATA,
      context.getHandler(),
    );
    if (stepUp !== undefined) {
      await checkStepUp(
        context.switchToHttp().getRequest<AuthenticatedRequest>(),
        principal,
        stepUp,
      );
    }
    return true;
  }
}

/**
 * Handler parameter that receives the verified caller:
 *
 *   @Get() list(@CurrentPrincipal() principal: Principal) {}
 *
 * Undefined on a @Public() route called without a token.
 */
export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Principal | undefined => {
    const state = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest>().hkAuth;
    return state?.status === 'authenticated' ? state.principal : undefined;
  },
);

/**
 * Handler parameter that receives the id of the step-up the request was
 * confirmed with (ADR 0086), for the action's own audit record:
 *
 *   @RequireStepUp('core.roles.update')
 *   update(@CurrentStepUp() stepUpId: string) {}
 *
 * Undefined on a route that needs none, or where it was waived.
 */
export const CurrentStepUp = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string | undefined =>
    context.switchToHttp().getRequest<AuthenticatedRequest>().hkStepUpId,
);
