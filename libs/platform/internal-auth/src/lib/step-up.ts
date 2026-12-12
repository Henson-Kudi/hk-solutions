import { AppError } from '@hk/platform/errors';
import {
  createUuidV7Generator,
  isUuid,
  systemClock,
  type Clock,
} from '@hk/platform/universal';
import {
  SignJWT,
  decodeJwt,
  decodeProtectedHeader,
  importJWK,
  jwtVerify,
} from 'jose';
import { ALGORITHM, type PrivateJwk, type PublicJwk } from './tokens';

/**
 * Step-up tokens (ADR 0086): proof that a person, in one session, has just
 * confirmed one action with one request, and nothing else.
 *
 * Core signs them once the person has proved it is them. The service that
 * runs the action checks every claim against the request in front of it:
 * the person, the session, the business, the action, the request's
 * fingerprint and its Idempotency-Key. Single use comes from the key: the
 * idempotency layer runs the action at most once for it, and releases it
 * when the action fails, so the same request can be tried again.
 *
 * Changes here need Henson's line-by-line review.
 */

/** The header the token travels in. Never an address, never logged. */
export const STEP_UP_TOKEN_HEADER = 'Step-Up-Token';

/** How long a step-up token lives: two minutes (ADR 0086). */
export const STEP_UP_TTL_SECONDS = 120;

export const STEP_UP_ERRORS = {
  /** 403. The action needs a step-up, and the request has no token. */
  REQUIRED: 'STEP_UP_REQUIRED',
  /** 403. The token is not for this request. Why goes to the log only. */
  INVALID: 'STEP_UP_INVALID',
  /** 500. A route needs a step-up, and the service cannot check one. */
  NOT_INSTALLED: 'STEP_UP_NOT_INSTALLED',
  /** 500. A route names an action that is not registered for it. */
  NOT_REGISTERED: 'STEP_UP_NOT_REGISTERED',
} as const;

/** The methods an action can use: it changes something. */
export type StepUpMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * An action that needs a step-up, as the contracts register it. The route
 * is the pattern the service declares: "/me/passkeys/:passkeyId".
 */
export interface StepUpAction {
  /** "core.passkeys.remove". */
  readonly action: string;
  /** The service that runs it, and the audience of its tokens. */
  readonly service: string;
  readonly method: StepUpMethod;
  readonly route: string;
}

/** What a step-up token proves. */
export interface StepUpGrant {
  /** The step-up it came from: the action's own record names it (ADR 0086). */
  readonly stepUpId: string;
  readonly userId: string;
  readonly sessionId: string;
  /** The business the action is in, or null for an action on the account. */
  readonly businessId: string | null;
  readonly action: string;
  /** The service that runs the action. */
  readonly service: string;
  /**
   * The keyed fingerprint of the request (ADR 0089): createRequestFingerprint
   * of @hk/platform/idempotency, under the key core and the service share.
   */
  readonly requestHash: string;
  readonly idempotencyKey: string;
}

/** Why a step-up token was refused. For logs and tests; the caller hears 403. */
export type StepUpRejection =
  | 'malformed'
  | 'algorithm'
  | 'unknown-issuer'
  | 'unknown-key'
  | 'signature'
  | 'expired'
  | 'lifetime'
  | 'claims'
  /** A valid token, for another request: another person, session, action... */
  | 'mismatch';

export class StepUpError extends AppError {
  readonly reason: StepUpRejection;

  constructor(reason: StepUpRejection, cause?: unknown) {
    super(
      STEP_UP_ERRORS.INVALID,
      403,
      'This confirmation is not for this request. Confirm it again.',
      cause === undefined ? {} : { cause },
    );
    this.name = 'StepUpError';
    this.reason = reason;
  }
}

export interface StepUpSignerOptions {
  /** The service that signs: "core". */
  issuer: string;
  privateJwk: PrivateJwk;
  clock?: Clock;
}

export interface StepUpSigner {
  sign(grant: StepUpGrant): Promise<{ token: string; expiresAt: string }>;
}

const nextId = createUuidV7Generator();

export const createStepUpSigner = (
  options: StepUpSignerOptions,
): StepUpSigner => {
  const { issuer, privateJwk } = options;
  const clock = options.clock ?? systemClock;
  if (
    privateJwk.kty !== 'EC' ||
    privateJwk.crv !== 'P-256' ||
    !privateJwk.d ||
    !privateJwk.kid
  ) {
    throw new Error('The signing key must be a P-256 private JWK with a kid.');
  }
  const key = importJWK(privateJwk, ALGORITHM);

  return {
    sign: async (grant) => {
      const issuedAt = Math.floor(clock.now().getTime() / 1_000);
      const expiresAt = issuedAt + STEP_UP_TTL_SECONDS;
      const token = await new SignJWT({
        token_use: 'step_up',
        sup: grant.stepUpId,
        sid: grant.sessionId,
        ...(grant.businessId === null ? {} : { bid: grant.businessId }),
        act: grant.action,
        rh: grant.requestHash,
        idk: grant.idempotencyKey,
      })
        .setProtectedHeader({ alg: ALGORITHM, kid: privateJwk.kid, typ: 'JWT' })
        .setIssuer(issuer)
        .setAudience(grant.service)
        .setSubject(grant.userId)
        .setIssuedAt(issuedAt)
        .setExpirationTime(expiresAt)
        .setJti(nextId())
        .sign(await key);
      return { token, expiresAt: new Date(expiresAt * 1_000).toISOString() };
    },
  };
};

export interface StepUpVerifierOptions {
  /** This service's name. A token must be addressed to it. */
  audience: string;
  /**
   * The public keys of the services that may sign step-up tokens: core's,
   * by name. A key is looked up only under the issuer the token claims.
   */
  trustedIssuers: Readonly<Record<string, readonly PublicJwk[]>>;
  clock?: Clock;
  /** Allowed difference between this machine's clock and the issuer's. Defaults to 5. */
  clockToleranceSeconds?: number;
}

export interface StepUpVerifier {
  /** The audience it accepts: the service it runs in. */
  readonly audience: string;
  /** Resolves with what the token proves, or rejects with a StepUpError. */
  verify(token: string | undefined): Promise<StepUpGrant>;
}

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;

export const createStepUpVerifier = (
  options: StepUpVerifierOptions,
): StepUpVerifier => {
  const clock = options.clock ?? systemClock;
  const tolerance = options.clockToleranceSeconds ?? 5;

  const keys = new Map<string, Map<string, ReturnType<typeof importJWK>>>();
  for (const [issuer, jwks] of Object.entries(options.trustedIssuers)) {
    const byKid = new Map<string, ReturnType<typeof importJWK>>();
    for (const jwk of jwks) {
      if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.kid || 'd' in jwk) {
        throw new Error(
          `Trusted step-up key for "${issuer}" must be a P-256 public JWK with a kid.`,
        );
      }
      byKid.set(jwk.kid, importJWK(jwk, ALGORITHM));
    }
    keys.set(issuer, byKid);
  }

  const verify = async (token: string | undefined): Promise<StepUpGrant> => {
    if (
      typeof token !== 'string' ||
      token.length === 0 ||
      token.length > 4096
    ) {
      throw new StepUpError('malformed');
    }
    let header: ReturnType<typeof decodeProtectedHeader>;
    let unverified: ReturnType<typeof decodeJwt>;
    try {
      header = decodeProtectedHeader(token);
      unverified = decodeJwt(token);
    } catch (cause) {
      throw new StepUpError('malformed', cause);
    }
    if (header.alg !== ALGORITHM) throw new StepUpError('algorithm');
    if (typeof header.kid !== 'string' || typeof unverified.iss !== 'string') {
      throw new StepUpError('malformed');
    }
    const issuerKeys = keys.get(unverified.iss);
    if (!issuerKeys) throw new StepUpError('unknown-issuer');
    const key = issuerKeys.get(header.kid);
    if (!key) throw new StepUpError('unknown-key');

    const now = clock.now();
    let payload: Awaited<ReturnType<typeof jwtVerify>>['payload'];
    try {
      ({ payload } = await jwtVerify(token, await key, {
        algorithms: [ALGORITHM],
        issuer: unverified.iss,
        audience: options.audience,
        currentDate: now,
        clockTolerance: tolerance,
        requiredClaims: ['iss', 'aud', 'sub', 'iat', 'exp', 'jti'],
      }));
    } catch (cause) {
      const code = (cause as { code?: string }).code;
      throw new StepUpError(
        code === 'ERR_JWT_EXPIRED'
          ? 'expired'
          : code === 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED'
            ? 'signature'
            : 'claims',
        cause,
      );
    }

    const issuedAt = payload.iat as number;
    const expiresAt = payload.exp as number;
    if (issuedAt > Math.floor(now.getTime() / 1_000) + tolerance) {
      throw new StepUpError('claims');
    }
    if (expiresAt - issuedAt > STEP_UP_TTL_SECONDS) {
      throw new StepUpError('lifetime');
    }

    const businessId = payload['bid'];
    if (
      payload['token_use'] !== 'step_up' ||
      !isUuid(payload.sub) ||
      !isUuid(payload['sup']) ||
      !isUuid(payload['sid']) ||
      (businessId !== undefined && !isUuid(businessId)) ||
      !isText(payload['act'], 100) ||
      !isText(payload['rh'], 128) ||
      !isText(payload['idk'], 255)
    ) {
      throw new StepUpError('claims');
    }
    return Object.freeze({
      stepUpId: payload['sup'],
      userId: payload.sub,
      sessionId: payload['sid'],
      businessId: businessId ?? null,
      action: payload['act'],
      service: options.audience,
      requestHash: payload['rh'],
      idempotencyKey: payload['idk'],
    });
  };

  return { audience: options.audience, verify };
};
