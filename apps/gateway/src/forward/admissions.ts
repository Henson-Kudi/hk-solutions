import {
  ADMISSION_REFUSALS,
  CORE_GATEWAY_ROUTES,
  CORE_SERVICE,
  GATEWAY_SCOPES,
  admission,
  type Admission,
  type AdmissionRequest,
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

/** Asks core whether a request may go through (ADR 0067, ADR 0068). */
export interface Admissions {
  /**
   * Core's answer, or its refusal as it gave it, when it is one the contract
   * lists (ADMISSION_REFUSALS). Anything else that goes wrong is a 503 that
   * says nothing of why.
   */
  admit(request: AdmissionRequest): Promise<Admission>;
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
const isRefusal = (error: HttpClientError): boolean => {
  const listed: Readonly<Record<string, number>> = ADMISSION_REFUSALS;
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
  const core = createHttpClient({
    baseUrl: options.coreUrl,
    name: 'core-admissions',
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
          scopes: [GATEWAY_SCOPES.admit],
        })()),
      };
    },
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  return {
    admit: async (request) => {
      let answer: unknown;
      try {
        answer = (await core.post(CORE_GATEWAY_ROUTES.admit, { body: request }))
          .data;
      } catch (error) {
        if (
          error instanceof HttpClientError &&
          error.problem !== undefined &&
          isRefusal(error)
        ) {
          const { code, detail, details } = error.problem;
          throw new AppError(code, error.status, detail ?? 'Refused.', {
            ...(details === undefined ? {} : { details }),
          });
        }
        throw coreUnavailable(error);
      }
      const read = admission.safeParse(answer);
      if (!read.success) {
        // Core answered something the contract does not describe. Nobody is
        // let through on an answer that cannot be read.
        throw coreUnavailable(read.error);
      }
      return read.data;
    },
  };
};
