import {
  ADMIN_GATEWAY_SCOPES,
  CORE_ADMIN_GATEWAY_ROUTES,
  CORE_SERVICE,
  STAFF_SESSION_REFUSALS,
  authenticatedStaff,
  type AuthenticatedStaff,
} from '@hk/contracts/core-api';
import { AppError } from '@hk/platform/errors';
import { HttpClientError, createHttpClient } from '@hk/platform/http';
import {
  serviceTokenHeaders,
  type TokenSigner,
} from '@hk/platform/internal-auth';
import type { Logger } from '@hk/platform/logger';
import { currentRequestId } from '@hk/platform/nest';

export const ADMIN_GATEWAY_ERRORS = {
  /** 503. Core could not be asked, or its answer could not be read. */
  CORE_UNAVAILABLE: 'ADMIN_GATEWAY_CORE_UNAVAILABLE',
} as const;

/** Asks core whose staff session a token is (ADR 0121). */
export interface StaffSessions {
  /**
   * Core's answer, or its refusal as it gave it when the contract lists it
   * (STAFF_SESSION_REFUSALS). Anything else that goes wrong is a 503 that
   * says nothing of why.
   */
  authenticate(accessToken: string): Promise<AuthenticatedStaff>;
}

export interface StaffSessionsOptions {
  coreUrl: string;
  /** Signs as the admin gateway. */
  signer: TokenSigner;
  logger: Logger;
  timeoutMs: number;
  /** For tests. */
  fetch?: typeof fetch;
}

const coreUnavailable = (cause: unknown): AppError =>
  new AppError(
    ADMIN_GATEWAY_ERRORS.CORE_UNAVAILABLE,
    503,
    'The request could not be checked just now. Try again.',
    { cause },
  );

export const createStaffSessions = (
  options: StaffSessionsOptions,
): StaffSessions => {
  const client = createHttpClient({
    baseUrl: options.coreUrl,
    name: 'core-staff-sessions',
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
          scopes: [ADMIN_GATEWAY_SCOPES.authenticateStaff],
        })()),
      };
    },
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  return {
    authenticate: async (accessToken) => {
      let answer: unknown;
      try {
        answer = (
          await client.post(CORE_ADMIN_GATEWAY_ROUTES.authenticateStaff, {
            body: { accessToken },
          })
        ).data;
      } catch (error) {
        // Not every 401 of core is one to pass on: core answers 401 too when
        // it does not believe the admin gateway's own token. Passed on, that
        // would sign every member of staff out for a fault of the
        // deployment. So only a listed code, with its listed status.
        const listed: Readonly<Record<string, number>> = STAFF_SESSION_REFUSALS;
        const code =
          error instanceof HttpClientError ? error.problem?.code : undefined;
        if (
          error instanceof HttpClientError &&
          code !== undefined &&
          listed[code] === error.status
        ) {
          throw new AppError(
            code,
            error.status,
            error.problem?.detail ?? 'Refused.',
          );
        }
        throw coreUnavailable(error);
      }
      const read = authenticatedStaff.safeParse(answer);
      if (!read.success) {
        // Nobody is let through on an answer that cannot be read.
        throw coreUnavailable(read.error);
      }
      return read.data;
    },
  };
};
