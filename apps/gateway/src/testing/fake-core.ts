import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  CORE_GATEWAY_ROUTES,
  type Admission,
  type AuthenticatedSession,
} from '@hk/contracts/core-api';

/** One question the gateway asked about a request. */
export interface AdmissionAsked {
  headers: IncomingHttpHeaders;
  body: unknown;
}

/** A request the gateway forwarded to one of core's own public routes. */
export interface Forwarded {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  /** The body as core received it, as text. */
  body: string;
}

/** What the stand-in answers to one. A body that is not text is sent as JSON. */
export interface AdmissionAnswer {
  status: number;
  body: unknown;
}

/**
 * Stands in for core, for the gateway's tests: an HTTP server on a port of
 * its own that answers what the test tells it to. The gateway may not
 * import core, so its tests cannot start the real one.
 */
export interface FakeCore {
  url: string;
  /** What `/health/ready` answers. A function may take its time. */
  ready: number | (() => Promise<number>);
  /** What an admission is answered. Until a test says, a 500. */
  admit: (asked: AdmissionAsked) => AdmissionAnswer | Promise<AdmissionAnswer>;
  /** What "whose session is this?" is answered (ADR 0079). Until a test says, a 500. */
  authenticate: (
    asked: AdmissionAsked,
  ) => AdmissionAnswer | Promise<AdmissionAnswer>;
  /** The sessions it was asked about, in order. */
  sessions: AdmissionAsked[];
  /**
   * The requests forwarded to its own public routes (ADR 0079): any path
   * that is not a question or its health. Answered 200 until a test says.
   */
  forwarded: Forwarded[];
  /** What a forwarded request is answered. Until a test says, 200 { from: 'core' }. */
  answerForwarded: (forwarded: Forwarded) => AdmissionAnswer;
  /** The paths it was asked for, in order. */
  asked: string[];
  /** The admissions it was asked, in order. */
  admissions: AdmissionAsked[];
  /** How many requests the caller gave up on before they were answered. */
  dropped: number;
  stop(): Promise<void>;
}

/** Made up for the tests. */
export const ADMITTED: Admission = {
  userId: '0193a1f0-0000-7000-8000-00000000a001',
  sessionId: '0193a1f0-0000-7000-8000-00000000a002',
  tenantId: '0193a1f0-0000-7000-8000-00000000a003',
  businessId: '0193a1f0-0000-7000-8000-00000000b001',
  branchId: null,
  isOwner: false,
  permissions: ['invoices:issue', 'invoices:read'],
  accessExpiresAt: '2030-01-01T00:15:00.000Z',
};

/** Made up for the tests: whose session an access token is. */
export const SIGNED_IN: AuthenticatedSession = {
  userId: ADMITTED.userId,
  sessionId: ADMITTED.sessionId,
  method: 'password',
  signedInAt: '2030-01-01T00:00:00.000Z',
  accessExpiresAt: '2030-01-01T00:15:00.000Z',
  setupOnly: false,
};

/** Core says whose session the token is. */
export const knows = (
  overrides: Partial<AuthenticatedSession> = {},
): (() => AdmissionAnswer) => {
  const body = { ...SIGNED_IN, ...overrides };
  return () => ({ status: 200, body });
};

/** Core lets the request through. */
export const admits = (
  overrides: Partial<Admission> = {},
): (() => AdmissionAnswer) => {
  const body = { ...ADMITTED, ...overrides };
  return () => ({ status: 200, body });
};

/** Core refuses, as it does: problem details with a code. */
export const refuses = (
  status: number,
  code: string,
  more: Record<string, unknown> = {},
): (() => AdmissionAnswer) => {
  const body = {
    type: 'about:blank',
    title: 'Refused',
    status,
    code,
    detail: `Refused as ${code}.`,
    ...more,
  };
  return () => ({ status, body });
};

const read = (request: NodeJS.ReadableStream): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

export const startFakeCore = async (): Promise<FakeCore> => {
  const core: FakeCore = {
    url: '',
    ready: 200,
    admit: () => ({ status: 500, body: 'no answer was set for the test' }),
    authenticate: () => ({
      status: 500,
      body: 'no answer was set for the test',
    }),
    asked: [],
    admissions: [],
    sessions: [],
    forwarded: [],
    answerForwarded: () => ({ status: 200, body: { from: 'core' } }),
    dropped: 0,
    stop: () => Promise.resolve(),
  };
  const server: Server = createServer((request, response) => {
    core.asked.push(request.url ?? '');
    response.on('close', () => {
      if (!response.writableEnded) core.dropped += 1;
    });
    const answer = async (): Promise<AdmissionAnswer> => {
      if (request.url === CORE_GATEWAY_ROUTES.admit) {
        const asked = {
          headers: request.headers,
          body: parsed((await read(request)).toString('utf8')),
        };
        core.admissions.push(asked);
        return core.admit(asked);
      }
      if (request.url === CORE_GATEWAY_ROUTES.authenticateSession) {
        const asked = {
          headers: request.headers,
          body: parsed((await read(request)).toString('utf8')),
        };
        core.sessions.push(asked);
        return core.authenticate(asked);
      }
      if (request.url !== '/health/ready') {
        const forwarded: Forwarded = {
          method: request.method ?? '',
          url: request.url ?? '',
          headers: request.headers,
          body: (await read(request)).toString('utf8'),
        };
        core.forwarded.push(forwarded);
        return core.answerForwarded(forwarded);
      }
      const status =
        typeof core.ready === 'number' ? core.ready : await core.ready();
      return { status, body: { status: status === 200 ? 'ok' : 'error' } };
    };
    answer().then(
      ({ status, body }) => {
        const text = typeof body === 'string' ? body : JSON.stringify(body);
        response.writeHead(status, {
          'content-type':
            typeof body === 'string'
              ? 'text/plain'
              : status >= 400
                ? 'application/problem+json'
                : 'application/json',
        });
        response.end(text);
      },
      () => response.destroy(),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  core.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  core.stop = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return core;
};

/** A port nothing listens on. */
export const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
