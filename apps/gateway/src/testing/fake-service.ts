import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** One request a service was sent. */
export interface ServiceRequest {
  method: string;
  /** The path and query, as it arrived. */
  url: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export interface ServiceAnswer {
  status: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
}

/**
 * What a service does with a request:
 *
 * - an answer;
 * - 'silent': it takes the request and never answers;
 * - 'breaks': it drops the connection without a word;
 * - 'breaks-midway': it starts an answer and drops the connection;
 * - 'stalls-midway': it starts an answer and never finishes it.
 */
export type ServiceBehaviour =
  ServiceAnswer | 'silent' | 'breaks' | 'breaks-midway' | 'stalls-midway';

/** Stands in for a service behind the gateway. */
export interface FakeService {
  url: string;
  /** The requests it was sent, in order. */
  requests: ServiceRequest[];
  answer: (request: ServiceRequest) => ServiceBehaviour;
  stop(): Promise<void>;
}

export const startFakeService = async (): Promise<FakeService> => {
  const service: FakeService = {
    url: '',
    requests: [],
    answer: () => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: '{"from":"the service"}',
    }),
    stop: () => Promise.resolve(),
  };
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('error', () => undefined);
    request.on('end', () => {
      const received: ServiceRequest = {
        method: request.method ?? '',
        url: request.url ?? '',
        headers: request.headers,
        body: Buffer.concat(chunks),
      };
      service.requests.push(received);
      const behaviour = service.answer(received);
      if (behaviour === 'silent') {
        return;
      }
      if (behaviour === 'breaks') {
        request.socket.destroy();
        return;
      }
      if (behaviour === 'breaks-midway' || behaviour === 'stalls-midway') {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.write('the first half, and then');
        if (behaviour === 'breaks-midway') {
          setTimeout(() => request.socket.destroy(), 50);
        }
        return;
      }
      response.writeHead(behaviour.status, behaviour.headers);
      response.end(behaviour.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  service.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  service.stop = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return service;
};
