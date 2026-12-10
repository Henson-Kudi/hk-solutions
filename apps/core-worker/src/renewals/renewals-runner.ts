import type {
  ChargingService,
  RenewalNotes,
} from '@hk/core/billing/application';
import type { Logger } from '@hk/platform/logger';
import type { Clock } from '@hk/platform/universal';

export interface RenewalsRunnerOptions {
  /** Where the businesses that are due are noted (ADR 0077). */
  notes: Pick<RenewalNotes, 'claimDue'>;
  /** Looks at one business: billing's `renewDue`. */
  charging: Pick<ChargingService, 'renewDue'>;
  clock: Clock;
  /** Resolves when the schema has every migration of this release. */
  schemaReady: () => Promise<unknown>;
  logger: Logger;
  /** How long from the end of one pass to the start of the next: 15 minutes. */
  intervalMs: number;
  /** How long to wait before asking again whether the schema is ready. */
  retryMs: number;
  /** How many businesses are taken at a time. */
  batchSize: number;
  /** How long a business taken is kept from other workers: an hour. */
  leaseMs: number;
}

export interface RenewalsRunner {
  /** Runs a pass once the schema is ready, then once every interval. Returns at once. */
  start(): void;
  /** Stops before the next business, and returns once the pass has. */
  stop(): Promise<void>;
}

/**
 * Runs the renewals scheduler (ADR 0077): once when the worker starts,
 * then every interval. A pass takes the businesses that are due, a batch
 * at a time, until fewer than a batch are left, and looks at each:
 * billing expires what is past its margin, issues the renewal whose lead
 * days have begun, and says when to look again.
 *
 * What it logs, for whoever watches the logs:
 * - `renewal not done`, a warning, for a business whose look failed: the
 *   tenant and the business. Nothing it did is kept; it is looked at
 *   again when its lease ends, about an hour later;
 * - `renewals not done`, a warning, when the due businesses could not be
 *   taken at all;
 * - `renewals done`, with the counts, after a pass that looked at any.
 *
 * Two workers can run at once: a business one of them took is skipped by
 * the other until its lease ends.
 */
export const createRenewalsRunner = (
  options: RenewalsRunnerOptions,
): RenewalsRunner => {
  const { notes, charging, clock, logger } = options;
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

  const runOnce = async (): Promise<void> => {
    const counts = { looked: 0, issued: 0, expired: 0, failed: 0 };
    try {
      for (;;) {
        const now = clock.now();
        const taken = await notes.claimDue(
          now.toISOString(),
          options.batchSize,
          new Date(now.getTime() + options.leaseMs).toISOString(),
        );
        for (const note of taken) {
          if (!running) break;
          counts.looked += 1;
          try {
            const outcome = await charging.renewDue({ note });
            if (outcome.issued) counts.issued += 1;
            counts.expired += outcome.expired.length;
          } catch (err) {
            counts.failed += 1;
            logger.warn('renewal not done', {
              tenantId: note.tenantId,
              businessId: note.businessId,
              err,
            });
          }
        }
        if (!running || taken.length < options.batchSize) break;
      }
    } catch (err) {
      logger.warn('renewals not done', { err });
    }
    if (counts.looked > 0) {
      logger.info('renewals done', counts);
    }
  };

  const run = async (): Promise<void> => {
    while (running) {
      try {
        await options.schemaReady();
      } catch (err) {
        // Once: the readiness report says the rest.
        if (!saidWaiting) {
          saidWaiting = true;
          logger.warn('renewals wait for the migrator', { err });
        }
        await pause(options.retryMs);
        continue;
      }
      if (!running) {
        return;
      }
      await runOnce();
      if (running) {
        await pause(options.intervalMs);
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
