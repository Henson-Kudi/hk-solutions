import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { PORTS } from './stack';

const ROOT = resolve(__dirname, '../../..');

export interface Web {
  /** The page's address: "localhost", where a browser keeps a Secure cookie. */
  url: string;
  stop(): void;
}

/**
 * The web app as built (nx run e2e:e2e builds it first), served by Vite's
 * preview server, which sends /v1 to the test stack's gateway: one origin
 * for the page and the API, as in production (ADR 0137).
 */
export const serveWeb = async (): Promise<Web> => {
  const url = `http://localhost:${PORTS.web}`;
  const server = spawn(
    process.execPath,
    [
      join(ROOT, 'node_modules/vite/bin/vite.js'),
      'preview',
      '--config',
      join(ROOT, 'apps/web/vite.config.mts'),
      '--port',
      String(PORTS.web),
      '--strictPort',
    ],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        HK_GATEWAY_URL: `http://127.0.0.1:${PORTS.gateway}`,
      },
      stdio: ['ignore', 'ignore', 'inherit'],
    },
  );
  const stop = () => {
    server.kill();
  };

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error('the web preview server stopped while starting');
    }
    try {
      const page = await fetch(url);
      if (page.ok) return { url, stop };
    } catch {
      // Not listening yet.
    }
    await sleep(500);
  }
  stop();
  throw new Error('the web preview server did not start within a minute');
};
