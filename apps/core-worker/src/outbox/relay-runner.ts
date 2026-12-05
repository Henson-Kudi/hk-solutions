import type { Logger } from '@hk/platform/logger';
import type { OutboxRelay } from '@hk/platform/outbox';

export interface RelayRunnerOptions {
  relay: Pick<OutboxRelay, 'start' | 'stop'>;
  /** Resolves when the schema has every migration of this release. */
  schemaReady: () => Promise<unknown>;
  logger: Logger;
  /** How long to wait before asking again whether the schema is ready. */
  retryMs: number;
}

export interface RelayRunner {
  /** Starts the relay once the schema is ready. Returns at once. */
  start(): void;
  /** Stops waiting, or stops the relay after the pass in progress. */
  stop(): Promise<void>;
}

/**
 * Runs the outbox relay, but not before the schema is up to date (ADR 0072).
 *
 * The worker never applies a migration (ADR 0061). Until the migrator has
 * run, it waits and asks again: the code expects tables and columns that
 * may not be there yet.
 */
export const createRelayRunner = (options: RelayRunnerOptions): RelayRunner => {
  const { relay, logger } = options;
  let running = false;
  let waiting: Promise<void> | undefined;
  let wake: (() => void) | undefined;

  const pause = (milliseconds: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, milliseconds);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  const waitForSchema = async (): Promise<void> => {
    let said = false;
    while (running) {
      try {
        await options.schemaReady();
      } catch (err) {
        // Once: the readiness report says the rest.
        if (!said) {
          said = true;
          logger.warn('the outbox relay waits for the migrator', { err });
        }
        await pause(options.retryMs);
        continue;
      }
      // Told to stop while the question was out: the relay must not start
      // after the stop, on connections that are being closed.
      if (!running) {
        return;
      }
      relay.start();
      logger.info('outbox relay started');
      return;
    }
  };

  return {
    start: () => {
      if (running) {
        return;
      }
      running = true;
      waiting = waitForSchema();
    },
    stop: async () => {
      running = false;
      wake?.();
      await waiting;
      waiting = undefined;
      await relay.stop();
    },
  };
};
