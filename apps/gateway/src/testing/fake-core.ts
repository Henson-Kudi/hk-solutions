import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Stands in for core, for the gateway's tests: an HTTP server on a port of
 * its own that answers what the test tells it to. The gateway may not
 * import core, so its tests cannot start the real one.
 */
export interface FakeCore {
  url: string;
  /** What `/health/ready` answers. A function may take its time. */
  ready: number | (() => Promise<number>);
  /** The paths it was asked for, in order. */
  asked: string[];
  /** How many requests the caller gave up on before they were answered. */
  dropped: number;
  stop(): Promise<void>;
}

export const startFakeCore = async (): Promise<FakeCore> => {
  const core: FakeCore = {
    url: '',
    ready: 200,
    asked: [],
    dropped: 0,
    stop: () => Promise.resolve(),
  };
  const server: Server = createServer((request, response) => {
    core.asked.push(request.url ?? '');
    response.on('close', () => {
      if (!response.writableEnded) core.dropped += 1;
    });
    const answer = async (): Promise<number> => {
      if (request.url !== '/health/ready') return 404;
      return typeof core.ready === 'number' ? core.ready : core.ready();
    };
    answer().then(
      (status) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({ status: status === 200 ? 'ok' : 'error' }),
        );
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
