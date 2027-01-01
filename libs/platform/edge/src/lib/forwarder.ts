import type {
  IncomingHttpHeaders,
  IncomingMessage,
  ServerResponse,
} from 'node:http';
import { AppError } from '@hk/platform/errors';
import { createProxyMiddleware } from 'http-proxy-middleware';

/**
 * The answers of a forward that failed (ADR 0070). The codes are the ones
 * clients of the merchant gateway already know; every gateway uses them.
 */
export const FORWARDING_ERRORS = {
  /** 502. The service could not be reached, or broke off. */
  UPSTREAM_UNREACHABLE: 'GATEWAY_UPSTREAM_UNREACHABLE',
  /** 504. The service did not answer in time. */
  UPSTREAM_TIMEOUT: 'GATEWAY_UPSTREAM_TIMEOUT',
} as const;

/** Where one request goes, and as whom. */
export interface Forwarding {
  /** The service: "http://sales:3000". */
  target: string;
  /** The path and query the service is asked for: "/sales/invoices?page=2". */
  path: string;
  /** The 60-second token the gateway minted for this request (ADR 0007). */
  token: string;
  requestId?: string;
  /** Where the request came from, as the gateway found it (ADR 0071). */
  clientAddress?: string;
  /**
   * For the few routes whose answer the gateway must change (ADR 0131):
   * the service's whole answer is read, and the client gets what this
   * makes of it. Without it, the answer streams back as it comes.
   */
  exchange?: Exchange;
}

/** A service's answer, read whole. */
export interface ServiceAnswer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/** What the client gets in its place: the status and headers stay. */
export interface ExchangedAnswer {
  body: Buffer;
  /** Set-Cookie lines to add. */
  setCookie?: readonly string[];
}

export interface Exchange {
  /**
   * Sent to the service in place of the client's body. The caller reads
   * and drops the client's own first, so nothing else follows it.
   */
  body?: Buffer;
  answer(answer: ServiceAnswer): ExchangedAnswer;
}

/**
 * The most of an answer an exchange reads. The answers it is for are a few
 * hundred bytes; anything past this is not one of them, and is a 502.
 */
export const EXCHANGE_LIMIT_BYTES = 64 * 1024;

/** Sends a request on to a service, and its answer back, as they come. */
export interface Forwarder {
  /**
   * Resolves when the answer has been sent, or the client has gone. Rejects,
   * with nothing sent, when the service cannot be reached (502) or goes
   * silent for too long (504).
   */
  forward(
    request: IncomingMessage,
    response: ServerResponse,
    to: Forwarding,
  ): Promise<void>;
}

export interface ForwarderOptions {
  /** How long a service may stay silent before the gateway gives up on it. */
  timeoutMs: number;
  /**
   * What the client sent that the service is not given, beside
   * NOT_PASSED_ON: the headers a gateway reads and the service must not,
   * such as the business a request names.
   */
  alsoNotPassedOn?: readonly string[];
}

interface InFlight {
  target: string;
  path: string;
  exchange?: Exchange;
  timedOut: boolean;
  fail(error: Error): void;
}

const flights = new WeakMap<IncomingMessage, InFlight>();

const flightOf = (request: IncomingMessage): InFlight => {
  const flight = flights.get(request);
  if (flight === undefined) {
    throw new Error('A request reached the forwarder without a destination.');
  }
  return flight;
};

/**
 * What the client sent that no service is given:
 *
 * - cookies: nothing behind the gateway uses any;
 * - what it says of its own address. A client can write anything there.
 *   X-Forwarded-For is set again below, to the one address the gateway
 *   found for itself (ADR 0071);
 * - Expect. This server has answered it already, and the library that
 *   sends the request on treats a request with one differently.
 *
 * Its Authorization is not in the list because it is replaced: the session
 * token is the gateway's and core's business, and the service gets the
 * gateway's token in its place.
 */
export const NOT_PASSED_ON: readonly string[] = [
  'cookie',
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-port',
  'x-forwarded-proto',
  'x-real-ip',
  'expect',
];

export const createForwarder = (options: ForwarderOptions): Forwarder => {
  const dropped = [...NOT_PASSED_ON, ...(options.alsoNotPassedOn ?? [])];
  const proxyOf = (exchanging: boolean) =>
    createProxyMiddleware<IncomingMessage, ServerResponse>({
      // The library's own answers to an error are plain text. Ours are below.
      ejectPlugins: true,
      plugins: [
        (server) => {
          server.on('proxyReq', (outgoing, request) => {
            // Only to tell a silence from a broken connection: the library
            // ends both the same way.
            outgoing.once('timeout', () => {
              const flight = flights.get(request);
              if (flight !== undefined) flight.timedOut = true;
            });
            const body = flights.get(request)?.exchange?.body;
            if (body !== undefined) {
              outgoing.setHeader('content-type', 'application/json');
              outgoing.setHeader('content-length', body.length);
              outgoing.write(body);
            }
          });
          server.on('error', (error, request) => {
            // Without a request there is nobody to tell.
            if (request !== undefined) flights.get(request)?.fail(error);
          });
          if (exchanging) {
            server.on('proxyRes', (answer, request, response) => {
              const flight = flights.get(request);
              if (flight?.exchange !== undefined)
                exchangeAnswer(answer, response, flight.exchange, flight.fail);
            });
          }
        },
      ],
      router: (request) => flightOf(request).target,
      pathRewrite: (_path, request) => flightOf(request).path,
      // The Host the service sees is its own, not the public one.
      changeOrigin: true,
      proxyTimeout: options.timeoutMs,
      selfHandleResponse: exchanging,
    });
  const streaming = proxyOf(false);
  const exchanging = proxyOf(true);

  return {
    forward: (request, response, to) =>
      new Promise<void>((resolve, reject) => {
        const flight: InFlight = {
          target: to.target,
          path: to.path,
          ...(to.exchange === undefined ? {} : { exchange: to.exchange }),
          timedOut: false,
          fail: (error) => {
            if (response.headersSent) {
              // The answer had begun. It cannot be taken back, only cut. The
              // library cuts it too when the service breaks off; this is for
              // a failure it reports without doing so.
              response.destroy(error);
              resolve();
              return;
            }
            reject(
              flight.timedOut
                ? new AppError(
                    FORWARDING_ERRORS.UPSTREAM_TIMEOUT,
                    504,
                    'The service did not answer in time.',
                    { cause: error },
                  )
                : new AppError(
                    FORWARDING_ERRORS.UPSTREAM_UNREACHABLE,
                    502,
                    'The service could not be reached.',
                    { cause: error },
                  ),
            );
          },
        };
        flights.set(request, flight);

        // On the request itself, before it is sent on: the library copies
        // these headers as they are at that moment.
        for (const header of dropped) {
          delete request.headers[header];
        }
        request.headers.authorization = `Bearer ${to.token}`;
        if (to.clientAddress !== undefined) {
          // The gateway's own finding, in place of whatever the client wrote.
          request.headers['x-forwarded-for'] = to.clientAddress;
        }
        if (to.requestId !== undefined) {
          request.headers['x-request-id'] = to.requestId;
        }

        if (to.exchange?.body !== undefined) {
          delete request.headers['content-length'];
          delete request.headers['transfer-encoding'];
        }

        response.once('close', resolve);
        const proxy = to.exchange === undefined ? streaming : exchanging;
        proxy(request, response, (error) => {
          if (error instanceof Error) flight.fail(error);
        }).catch(flight.fail);
      }),
  };
};

/**
 * Reads the service's answer whole, then sends the client what the
 * exchange makes of it, with the service's status and headers. An answer
 * past EXCHANGE_LIMIT_BYTES, or one the gateway cannot read as it is
 * (compressed), is cut short as a failure.
 */
function exchangeAnswer(
  answer: IncomingMessage,
  response: ServerResponse,
  exchange: Exchange,
  fail: (error: Error) => void,
): void {
  const encoding = answer.headers['content-encoding'];
  if (encoding !== undefined && encoding !== 'identity') {
    answer.resume();
    fail(new Error('An exchanged answer came compressed.'));
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  answer.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > EXCHANGE_LIMIT_BYTES) {
      answer.destroy();
      fail(new Error('An exchanged answer was too large.'));
      return;
    }
    chunks.push(chunk);
  });
  answer.on('error', fail);
  answer.on('end', () => {
    if (size > EXCHANGE_LIMIT_BYTES) return;
    let changed: ExchangedAnswer;
    try {
      changed = exchange.answer({
        status: answer.statusCode ?? 502,
        headers: answer.headers,
        body: Buffer.concat(chunks),
      });
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    for (const [name, value] of Object.entries(answer.headers)) {
      if (value === undefined) continue;
      if (['content-length', 'transfer-encoding', 'connection'].includes(name))
        continue;
      response.setHeader(name, value);
    }
    if (changed.setCookie !== undefined && changed.setCookie.length > 0) {
      const earlier = answer.headers['set-cookie'] ?? [];
      response.setHeader('set-cookie', [...earlier, ...changed.setCookie]);
    }
    response.setHeader('content-length', changed.body.length);
    response.statusCode = answer.statusCode ?? 502;
    response.end(changed.body);
  });
}
