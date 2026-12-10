import type { IncomingMessage, ServerResponse } from 'node:http';
import { AppError } from '@hk/platform/errors';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { BRANCH_HEADER, BUSINESS_HEADER, GATEWAY_ERRORS } from './request';

/** Where one request goes, and as whom. */
export interface Forwarding {
  /** The service: "http://sales:3000". */
  target: string;
  /** The path and query the service is asked for: "/sales/invoices?page=2". */
  path: string;
  /**
   * The 60-second token the gateway minted for this request (ADR 0007): a
   * user token, a person token, or the gateway's own service token for a
   * request with no session (ADR 0079).
   */
  token: string;
  requestId?: string;
  /** Where the request came from, as the gateway found it (ADR 0071). */
  clientAddress?: string;
}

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
}

interface InFlight {
  target: string;
  path: string;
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
 * What the client sent that the service is not given:
 *
 * - the business and the branch it named: the token says where the request
 *   is, after core checked. A service must not have a second place to read
 *   it from;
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
  BUSINESS_HEADER,
  BRANCH_HEADER,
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
  const proxy = createProxyMiddleware<IncomingMessage, ServerResponse>({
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
        });
        server.on('error', (error, request) => {
          // Without a request there is nobody to tell.
          if (request !== undefined) flights.get(request)?.fail(error);
        });
      },
    ],
    router: (request) => flightOf(request).target,
    pathRewrite: (_path, request) => flightOf(request).path,
    // The Host the service sees is its own, not the public one.
    changeOrigin: true,
    proxyTimeout: options.timeoutMs,
  });

  return {
    forward: (request, response, to) =>
      new Promise<void>((resolve, reject) => {
        const flight: InFlight = {
          target: to.target,
          path: to.path,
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
                    GATEWAY_ERRORS.UPSTREAM_TIMEOUT,
                    504,
                    'The service did not answer in time.',
                    { cause: error },
                  )
                : new AppError(
                    GATEWAY_ERRORS.UPSTREAM_UNREACHABLE,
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
        for (const header of NOT_PASSED_ON) {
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

        response.once('close', resolve);
        proxy(request, response, (error) => {
          if (error instanceof Error) flight.fail(error);
        }).catch(flight.fail);
      }),
  };
};
