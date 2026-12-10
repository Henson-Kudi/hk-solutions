import {
  ADMISSION_REFUSALS,
  CORE_GATEWAY_ROUTES,
  CORE_SERVICE,
  GATEWAY_SCOPES,
  SESSION_REFUSALS,
  admission,
  authenticatedSession,
  type Admission,
  type AdmissionRequest,
  type AuthenticatedSession,
} from '@hk/contracts/core-api';
import { AppError } from '@hk/platform/errors';
import { HttpClientError, createHttpClient } from '@hk/platform/http';
import {
  serviceTokenHeaders,
  type TokenSigner,
} from '@hk/platform/internal-auth';
import type { Logger } from '@hk/platform/logger';
import { currentRequestId } from '@hk/platform/nest';
import { GATEWAY_ERRORS } from './request';

/** Asks core whether a request may go through (ADR 0067, ADR 0068, ADR 0079). */
export interface Admissions {
  /**
   * For a route that needs a business. Core's answer, or its refusal as it
   * gave it, when it is one the contract lists (ADMISSION_REFUSALS).
   * Anything else that goes wrong is a 503 that says nothing of why.
   */
  admit(request: AdmissionRequest): Promise<Admission>;
  /**
   * For a route that needs a session and no business: whose session the
   * token is. Core's refusal is passed on when the contract lists it
   * (SESSION_REFUSALS); anything else is a 503, as for admit.
   */
  authenticate(accessToken: string): Promise<AuthenticatedSession>;
}

export interface AdmissionsOptions {
  coreUrl: string;
  /** Signs as the gateway. */
  signer: TokenSigner;
  logger: Logger;
  timeoutMs: number;
  /** For tests. */
  fetch?: typeof fetch;
}

/**
 * Whether core refused the request itself, in a way the client is to hear.
 *
 * Not every 401 of core is one: when core does not believe the gateway's
 * own token it answers 401 too. Passed on, that would tell every person
 * that their session is over, and sign them all out for a fault of the
 * deployment. So a refusal is passed on only when its code is listed, with
 * the status listed for it.
 */
const isRefusal = (
  error: HttpClientError,
  listed: Readonly<Record<string, number>>,
): boolean => {
  const code = error.problem?.code;
  return code !== undefined && listed[code] === error.status;
};

const coreUnavailable = (cause: unknown): AppError =>
  new AppError(
    GATEWAY_ERRORS.CORE_UNAVAILABLE,
    503,
    'The request could not be checked just now. Try again.',
    { cause },
  );

export const createAdmissions = (options: AdmissionsOptions): Admissions => {
  /** A client for one question, signed with that question's scope only. */
  const asking = (name: string, scope: string) =>
    createHttpClient({
      baseUrl: options.coreUrl,
      name,
      logger: options.logger,
      timeoutMs: options.timeoutMs,
      // The question is asked once. A repeat is the client's to make.
      retries: 0,
      headers: async () => {
        const requestId = currentRequestId();
        return {
          ...(requestId === undefined ? {} : { 'x-request-id': requestId }),
          ...(await serviceTokenHeaders(options.signer, {
            audience: CORE_SERVICE,
            scopes: [scope],
          })()),
        };
      },
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  const admissions = asking('core-admissions', GATEWAY_SCOPES.admit);
  const sessions = asking('core-sessions', GATEWAY_SCOPES.authenticateSession);

  /** Asks, and reads the answer as the contract describes it. */
  const ask = async <Answer>(
    client: ReturnType<typeof asking>,
    route: string,
    body: unknown,
    refusals: Readonly<Record<string, number>>,
    form: {
      safeParse(
        value: unknown,
      ): { success: true; data: Answer } | { success: false; error: unknown };
    },
  ): Promise<Answer> => {
    let answer: unknown;
    try {
      answer = (await client.post(route, { body })).data;
    } catch (error) {
      if (
        error instanceof HttpClientError &&
        error.problem !== undefined &&
        isRefusal(error, refusals)
      ) {
        const { code, detail, details } = error.problem;
        throw new AppError(code, error.status, detail ?? 'Refused.', {
          ...(details === undefined ? {} : { details }),
        });
      }
      throw coreUnavailable(error);
    }
    const read = form.safeParse(answer);
    if (!read.success) {
      // Core answered something the contract does not describe. Nobody is
      // let through on an answer that cannot be read.
      throw coreUnavailable(read.error);
    }
    return read.data;
  };

  return {
    admit: (request) =>
      ask(
        admissions,
        CORE_GATEWAY_ROUTES.admit,
        request,
        ADMISSION_REFUSALS,
        admission,
      ),
    authenticate: async (accessToken) => {
      const session = await ask(
        sessions,
        CORE_GATEWAY_ROUTES.authenticateSession,
        { accessToken },
        SESSION_REFUSALS,
        authenticatedSession,
      );
      // The person token carries it as a UTC instant: core's own form,
      // checked, so that a token core would refuse is never minted.
      const signedInAt = new Date(session.signedInAt);
      if (Number.isNaN(signedInAt.getTime())) {
        throw coreUnavailable(new Error('signedInAt is not an instant'));
      }
      return { ...session, signedInAt: signedInAt.toISOString() };
    },
  };
};
