import {
  BRANCH_HEADER,
  BUSINESS_HEADER,
  IDEMPOTENCY_KEY_HEADER,
  STEP_UP_TOKEN_HEADER,
} from '@hk/contracts/core-api';
import type { ZodType } from 'zod';
import { ApiProblem } from './errors';
import type { ApiRequest, Transport } from './transport';

/**
 * Where the session's access token comes from: the session store of
 * @hk/client/auth, which refreshes it and shares it between tabs.
 */
export interface TokenSource {
  /** The token to send, or null when nobody is signed in. */
  accessToken(): Promise<string | null>;
  /** After a 401 with `rejected`: a newer token, or null if the session is over. */
  renew(rejected: string): Promise<string | null>;
  /**
   * Core refused with IDENTITY_STRONG_FACTOR_REQUIRED: the person must set
   * up a passkey or the authenticator first (ADR 0094, ADR 0095). The
   * session shows that screen.
   */
  strongFactorRequired?(): void;
}

const STRONG_FACTOR_REQUIRED = 'IDENTITY_STRONG_FACTOR_REQUIRED';

/** The business a request is in, and its branch when it is for one. */
export interface Place {
  readonly businessId: string;
  readonly branchId?: string | null;
}

export interface CallOptions {
  /** For a route of the `business` kind. */
  readonly place?: Place;
  /**
   * For a write: the key to send it again with after an ApiUnreachable, so
   * it is done once. A new one is made when left out.
   */
  readonly idempotencyKey?: string;
  /** For an action that needs a step-up (ADR 0086). */
  readonly stepUpToken?: string;
}

export interface ApiClient {
  call(
    request: ApiRequest,
    schema?: undefined,
    options?: CallOptions,
  ): Promise<void>;
  call<T>(
    request: ApiRequest,
    schema: ZodType<T>,
    options?: CallOptions,
  ): Promise<T>;
}

export interface ApiClientOptions {
  readonly transport: Transport;
  readonly session: TokenSource;
  /** Makes Idempotency-Keys; a random UUID when left out. */
  readonly newKey?: () => string;
}

const SIGNED_OUT = { status: 401, code: 'IDENTITY_SESSION_INVALID' } as const;

/**
 * Calls a service as the signed-in person: their access token on every
 * request, a key on every write, and the business and branch when the
 * request is in one.
 *
 * A 401 means the token expired or was replaced: the client asks the
 * session for a newer one and sends the request once more, with the same
 * key, so a write is still done only once.
 */
export function createApiClient(options: ApiClientOptions): ApiClient {
  const newKey = options.newKey ?? (() => globalThis.crypto.randomUUID());

  async function call<T>(
    request: ApiRequest,
    schema?: ZodType<T>,
    callOptions: CallOptions = {},
  ): Promise<T | void> {
    const key =
      request.method === 'GET'
        ? undefined
        : (callOptions.idempotencyKey ?? newKey());
    const { place, stepUpToken } = callOptions;

    const sendWith = (token: string) => {
      const headers: Record<string, string> = {
        ...request.headers,
        authorization: `Bearer ${token}`,
      };
      if (place !== undefined) {
        headers[BUSINESS_HEADER] = place.businessId;
        if (place.branchId) headers[BRANCH_HEADER] = place.branchId;
      }
      if (key !== undefined) headers[IDEMPOTENCY_KEY_HEADER] = key;
      if (stepUpToken !== undefined)
        headers[STEP_UP_TOKEN_HEADER] = stepUpToken;
      const sent = { ...request, headers };
      return schema === undefined
        ? options.transport.send(sent)
        : options.transport.send(sent, schema);
    };

    const token = await options.session.accessToken();
    if (token === null) throw new ApiProblem(SIGNED_OUT);
    try {
      try {
        return await sendWith(token);
      } catch (thrown) {
        if (!(thrown instanceof ApiProblem) || thrown.problem.status !== 401)
          throw thrown;
        const newer = await options.session.renew(token);
        if (newer === null || newer === token) throw thrown;
        return await sendWith(newer);
      }
    } catch (thrown) {
      if (
        thrown instanceof ApiProblem &&
        thrown.problem.code === STRONG_FACTOR_REQUIRED
      )
        options.session.strongFactorRequired?.();
      throw thrown;
    }
  }

  return { call } as ApiClient;
}
