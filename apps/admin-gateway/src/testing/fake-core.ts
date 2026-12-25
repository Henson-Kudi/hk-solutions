import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  CORE_ADMIN_GATEWAY_ROUTES,
  type AuthenticatedStaff,
} from '@hk/contracts/core-api';

/** A question the admin gateway asked core. */
export interface Asked {
  headers: IncomingHttpHeaders;
  body: unknown;
}

/** A request the admin gateway forwarded to core. */
export interface Forwarded {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/** What the stand-in answers. A body that is not text is sent as JSON. */
export interface FakeAnswer {
  status: number;
  body: unknown;
}

/**
 * Stands in for core, for the admin gateway's tests. The admin gateway may
 * not import core, so its tests cannot start the real one.
 */
export interface FakeCore {
  url: string;
  /** What `/health/ready` answers. */
  ready: number;
  /** What "whose staff session is this?" is answered. Until a test says, a 500. */
  authenticate: (asked: Asked) => FakeAnswer | Promise<FakeAnswer>;
  /** What a forwarded request is answered. Until a test says, 200. */
  answer: (forwarded: Forwarded) => FakeAnswer | Promise<FakeAnswer>;
  /** The staff sessions it was asked about, in order. */
  sessions: Asked[];
  /** The requests forwarded to it, in order. */
  forwarded: Forwarded[];
  stop(): Promise<void>;
}

/** Made up for the tests. */
export const SIGNED_IN_STAFF: AuthenticatedStaff = {
  staffId: '0193a1f0-0000-7000-8000-00000000d001',
  sessionId: '0193a1f0-0000-7000-8000-00000000d002',
  permissions: ['platform:staff.view', 'platform:tenants.view'],
};

/** Core says whose staff session the token is. */
export const knowsStaff =
  (overrides: Partial<AuthenticatedStaff> = {}): (() => FakeAnswer) =>
  () => ({ status: 200, body: { ...SIGNED_IN_STAFF, ...overrides } });

/** Core refuses, as it does: problem details with a code. */
export const refuses =
  (status: number, code: string): (() => FakeAnswer) =>
  () => ({
    status,
    body: {
      type: 'about:blank',
      title: 'Refused',
      status,
      code,
      detail: `Refused as ${code}.`,
    },
  });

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
    authenticate: () => ({
      status: 500,
      body: 'no answer was set for the test',
    }),
    answer: () => ({ status: 200, body: { from: 'core' } }),
    sessions: [],
    forwarded: [],
    stop: () => Promise.resolve(),
  };
  const server: Server = createServer((request, response) => {
    const answer = async (): Promise<FakeAnswer> => {
      const body = await read(request);
      if (request.url === CORE_ADMIN_GATEWAY_ROUTES.authenticateStaff) {
        const asked = {
          headers: request.headers,
          body: parsed(body.toString('utf8')),
        };
        core.sessions.push(asked);
        return core.authenticate(asked);
      }
      if (request.url === '/health/ready') {
        return { status: core.ready, body: { status: 'checked' } };
      }
      const forwarded = {
        method: request.method ?? '',
        url: request.url ?? '',
        headers: request.headers,
        body,
      };
      core.forwarded.push(forwarded);
      return core.answer(forwarded);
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
