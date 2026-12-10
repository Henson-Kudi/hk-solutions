import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  generateEs256KeyPair,
  type PrivateJwk,
  type PublicJwk,
} from '@hk/platform/internal-auth';
import { createMemoryLogger, type MemoryLogger } from '@hk/platform/logger';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { GatewayAppModule } from '../app/app.module';
import { GATEWAY_APP_OPTIONS, setupGatewayApp } from '../app/create-app';
import {
  createGatewayParts,
  type GatewayParts,
  type GatewaySettings,
} from '../app/gateway-parts';

let pair: Promise<{ privateJwk: PrivateJwk; publicJwk: PublicJwk }> | undefined;

/** The gateway's key in the tests. Made when first asked for, kept nowhere. */
export const testKeys = (): Promise<{
  privateJwk: PrivateJwk;
  publicJwk: PublicJwk;
}> => (pair ??= generateEs256KeyPair('gateway-test-1'));

/** Settings a test can start the gateway with. Timeouts are short. */
export const testSettings = async (
  serviceUrls: Record<string, string>,
  overrides: Partial<GatewaySettings> = {},
): Promise<GatewaySettings> => ({
  serviceUrls,
  coreHealthTimeoutMs: 400,
  signingKey: (await testKeys()).privateJwk,
  admissionTimeoutMs: 400,
  upstreamTimeoutMs: 400,
  // A Redis that is not there: limits are then counted in memory, and a
  // test needs none. Too high to be reached unless a test lowers them.
  redisUrl: 'redis://127.0.0.1:1',
  trustedProxyHops: 0,
  addressPerMinute: 1_000_000,
  publicAddressPerMinute: 1_000_000,
  personPerMinute: 1_000_000,
  ...overrides,
});

export interface TestGateway {
  app: INestApplication;
  parts: GatewayParts;
  memory: MemoryLogger;
  /** Where it listens. */
  url: string;
  stop(): Promise<void>;
}

/**
 * The gateway as it is served, in this process, listening on a port of its
 * own. Its parts are made by createGatewayParts and installed by
 * setupGatewayApp, with the options createGatewayApp uses: the same three
 * things the server is made of.
 */
export const startTestGateway = async (
  settings: GatewaySettings,
): Promise<TestGateway> => {
  const memory = createMemoryLogger();
  const parts = createGatewayParts(settings, memory.logger);
  const moduleRef = await Test.createTestingModule({
    imports: [GatewayAppModule.register(parts)],
  }).compile();
  const app = moduleRef.createNestApplication({
    ...GATEWAY_APP_OPTIONS,
    logger: false,
  });
  setupGatewayApp(app, parts);
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return {
    app,
    parts,
    memory,
    url: `http://127.0.0.1:${port}`,
    stop: () => app.close(),
  };
};

export interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  /** The body read as JSON. */
  json: () => Record<string, unknown>;
}

export interface CallOptions {
  headers?: Record<string, string>;
  /** Sent in one piece, or piece by piece without saying its length first. */
  body?: string | Buffer | Buffer[];
}

/**
 * One request, sent as written. A client library would tidy a path such as
 * "/a/../b" before sending it, and what the gateway does with exactly that
 * is what some tests are about.
 */
export const call = (
  url: string,
  method: string,
  path: string,
  options: CallOptions = {},
): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const request = httpRequest(
      url,
      { method, path, headers: options.headers ?? {} },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('aborted', () =>
          reject(new Error('The answer was cut off.')),
        );
        response.on('end', () => {
          const body = Buffer.concat(chunks);
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body,
            json: () =>
              JSON.parse(body.toString('utf8')) as Record<string, unknown>,
          });
        });
      },
    );
    request.on('error', reject);
    if (Array.isArray(options.body)) {
      for (const piece of options.body) request.write(piece);
      request.end();
    } else {
      request.end(options.body);
    }
  });
