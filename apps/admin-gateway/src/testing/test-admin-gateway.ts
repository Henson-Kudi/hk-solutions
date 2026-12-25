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
import {
  createAdminGatewayParts,
  type AdminGatewayParts,
  type AdminGatewaySettings,
} from '../app/admin-gateway-parts';
import { AdminGatewayAppModule } from '../app/app.module';
import {
  ADMIN_GATEWAY_APP_OPTIONS,
  setupAdminGatewayApp,
} from '../app/create-app';

let pair: Promise<{ privateJwk: PrivateJwk; publicJwk: PublicJwk }> | undefined;

/** The admin gateway's key in the tests. Made when first asked for, kept nowhere. */
export const testKeys = (): Promise<{
  privateJwk: PrivateJwk;
  publicJwk: PublicJwk;
}> => (pair ??= generateEs256KeyPair('admin-gateway-test-1'));

/** Settings a test can start the admin gateway with. Timeouts are short. */
export const testSettings = async (
  coreUrl: string,
  overrides: Partial<AdminGatewaySettings> = {},
): Promise<AdminGatewaySettings> => ({
  coreUrl,
  coreHealthTimeoutMs: 400,
  signingKey: (await testKeys()).privateJwk,
  admissionTimeoutMs: 400,
  upstreamTimeoutMs: 400,
  // A Redis that is not there: limits are then counted in memory. Too high
  // to be reached unless a test lowers them.
  redisUrl: 'redis://127.0.0.1:1',
  trustedProxyHops: 0,
  allowedNetworks: [],
  addressPerMinute: 1_000_000,
  publicAddressPerMinute: 1_000_000,
  staffPerMinute: 1_000_000,
  ...overrides,
});

export interface TestAdminGateway {
  app: INestApplication;
  parts: AdminGatewayParts;
  memory: MemoryLogger;
  url: string;
  stop(): Promise<void>;
}

/** The admin gateway as it is served, in this process, on a port of its own. */
export const startTestAdminGateway = async (
  settings: AdminGatewaySettings,
): Promise<TestAdminGateway> => {
  const memory = createMemoryLogger();
  const parts = createAdminGatewayParts(settings, memory.logger);
  const moduleRef = await Test.createTestingModule({
    imports: [AdminGatewayAppModule.register(parts)],
  }).compile();
  const app = moduleRef.createNestApplication({
    ...ADMIN_GATEWAY_APP_OPTIONS,
    logger: false,
  });
  setupAdminGatewayApp(app, parts);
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
 * "/a/../b" before sending it, and what the admin gateway does with exactly that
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
