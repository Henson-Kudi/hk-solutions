import { API_PREFIX } from '@hk/contracts/core-api';
import type { ZodType } from 'zod';
import { ApiAnswerInvalid, ApiProblem, ApiUnreachable } from './errors';
import { isProblemBody } from './problem';

export type ApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiRequest {
  readonly method: ApiMethod;
  /** A service's route, as the contracts name it: "/me/businesses". */
  readonly path: string;
  /** Left out when undefined. */
  readonly query?: Readonly<Record<string, string | undefined>>;
  /** Sent as JSON. */
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  /** The caller's: a screen that closes stops its request. */
  readonly signal?: AbortSignal;
  /**
   * Finished by the browser even if the page goes meanwhile: for a request
   * that must reach the server, such as signing out (ADR 0138). Only for
   * a small body, as browsers cap these at 64 KiB.
   */
  readonly keepalive?: boolean;
}

export interface TransportOptions {
  /** Where the gateway is: "" for the page's own origin, as on the web. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
  /**
   * Whether cookies go with the requests. The web's refresh cookie is the
   * gateway's, on the page's own site: "same-origin" (the default).
   */
  readonly credentials?: RequestCredentials;
  /** How long an answer may take before it counts as none. */
  readonly timeoutMs?: number;
}

export interface Transport {
  /** A request whose answer is empty (204). */
  send(request: ApiRequest): Promise<void>;
  /** A request whose answer is checked against its contract. */
  send<T>(request: ApiRequest, schema: ZodType<T>): Promise<T>;
}

export const DEFAULT_TIMEOUT_MS = 30_000;

/** A route with its parameters filled in: "/branches/:branchId" → "/branches/0194…". */
export function pathOf(
  route: string,
  params: Readonly<Record<string, string>>,
): string {
  return route.replace(/:([A-Za-z]+)/g, (whole, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`No value for ${whole}`);
    return encodeURIComponent(value);
  });
}

const queryOf = (query: ApiRequest['query']): string => {
  const pairs = Object.entries(query ?? {}).filter(
    (pair): pair is [string, string] => pair[1] !== undefined,
  );
  return pairs.length === 0 ? '' : `?${new URLSearchParams(pairs)}`;
};

const readBody = async (response: Response): Promise<unknown> => {
  const text = await response.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * Talks to the gateway (plan section 13.1): JSON in and out, every address
 * under /v1. A refusal is an ApiProblem, no answer an ApiUnreachable, and an
 * answer its contract does not describe an ApiAnswerInvalid. Nothing here
 * is logged: requests and answers hold what people typed.
 */
export function createTransport(options: TransportOptions): Transport {
  const call = options.fetch ?? ((...args) => globalThis.fetch(...args));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function send<T>(
    request: ApiRequest,
    schema?: ZodType<T>,
  ): Promise<T | void> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal =
      request.signal === undefined
        ? timeout
        : AbortSignal.any([request.signal, timeout]);
    let response: Response;
    try {
      response = await call(
        `${options.baseUrl}${API_PREFIX}${request.path}${queryOf(request.query)}`,
        {
          method: request.method,
          headers: {
            accept: 'application/json',
            ...(request.body === undefined
              ? {}
              : { 'content-type': 'application/json' }),
            ...request.headers,
          },
          body:
            request.body === undefined
              ? undefined
              : JSON.stringify(request.body),
          credentials: options.credentials ?? 'same-origin',
          ...(request.keepalive === true ? { keepalive: true } : {}),
          signal,
        },
      );
    } catch (thrown) {
      // Stopped by the caller: theirs to know, not a failure.
      if (request.signal?.aborted) throw thrown;
      throw new ApiUnreachable();
    }

    const body = await readBody(response);
    if (!response.ok) {
      throw new ApiProblem(
        isProblemBody(body)
          ? body
          : { status: response.status, code: 'API_UNEXPECTED_ANSWER' },
      );
    }
    if (schema === undefined) return;
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiAnswerInvalid(
        request.path,
        parsed.error.issues.map((issue) => issue.path.join('.')),
      );
    }
    return parsed.data;
  }

  return { send } as Transport;
}
