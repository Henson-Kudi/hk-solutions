import type { Logger } from '@hk/platform/logger';

/**
 * One kind of row to delete once nothing needs it. `purge()` deletes up to
 * `batchSize` rows and returns how many: a full batch means there may be
 * more.
 */
export interface CleanupJob {
  name: string;
  batchSize: number;
  purge(): Promise<number>;
}

export interface SweeperOptions {
  jobs: readonly CleanupJob[];
  /** Resolves when the schema has every migration of this release. */
  schemaReady: () => Promise<unknown>;
  logger: Logger;
  /** How long from the end of one pass to the start of the next. */
  intervalMs: number;
  /**
   * The most batches one job deletes in one pass, so that one pass ends
   * soon even after a long stop. What is left waits for the next pass.
   */
  maxBatchesPerPass?: number;
}

export interface Sweeper {
  /** Runs a pass now, then one every interval. Returns at once. */
  start(): void;
  /** Stops after the batch in progress, and returns once it has. */
  stop(): Promise<void>;
}

/**
 * Runs the cleanup jobs, one after the other, at an interval (ADR 0073).
 *
 * Each job's batches lock what they delete and skip what another worker
 * holds, so two workers sweeping at once do not wait on each other.
 * A job that fails is logged and tried again next pass; the others still
 * run. No pass runs while the schema is older than the code.
 */
export const createSweeper = (options: SweeperOptions): Sweeper => {
  const { jobs, logger, intervalMs } = options;
  const maxBatches = options.maxBatchesPerPass ?? 100;
  let running = false;
  let loop: Promise<void> | undefined;
  let wake: (() => void) | undefined;
  let saidWaiting = false;

  const pause = (milliseconds: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, milliseconds);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  const sweep = async (job: CleanupJob): Promise<void> => {
    let deleted = 0;
    try {
      for (let batch = 0; running && batch < maxBatches; batch += 1) {
        const count = await job.purge();
        deleted += count;
        if (count < job.batchSize) {
          break;
        }
      }
    } catch (err) {
      logger.warn('cleanup failed', { job: job.name, deleted, err });
      return;
    }
    if (deleted > 0) {
      logger.info('cleanup deleted rows', { job: job.name, deleted });
    }
  };

  const pass = async (): Promise<void> => {
    try {
      await options.schemaReady();
    } catch (err) {
      // Once: the readiness report says the rest.
      if (!saidWaiting) {
        saidWaiting = true;
        logger.warn('cleanup waits for the migrator', { err });
      }
      return;
    }
    for (const job of jobs) {
      if (!running) {
        return;
      }
      await sweep(job);
    }
  };

  const run = async (): Promise<void> => {
    while (running) {
      await pass();
      if (running) {
        await pause(intervalMs);
      }
    }
  };

  return {
    start: () => {
      if (running) {
        return;
      }
      running = true;
      loop = run();
    },
    stop: async () => {
      running = false;
      wake?.();
      await loop;
      loop = undefined;
    },
  };
};
