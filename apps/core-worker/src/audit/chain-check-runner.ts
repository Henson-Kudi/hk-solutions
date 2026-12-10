import type { AuditChainCheck } from '@hk/core/audit/application';
import { AUDIT_CHECK_ERRORS } from '@hk/core/audit/domain';
import type { Logger } from '@hk/platform/logger';
import { isDomainError } from '@hk/platform/universal';

export interface ChainCheckRunnerOptions {
  check: Pick<AuditChainCheck, 'run'>;
  /** Resolves when the schema has every migration of this release. */
  schemaReady: () => Promise<unknown>;
  logger: Logger;
  /** How long from the end of one check to the start of the next: a day. */
  intervalMs: number;
  /** How long to wait before asking again whether the schema is ready. */
  retryMs: number;
}

export interface ChainCheckRunner {
  /** Checks once the schema is ready, then once every interval. Returns at once. */
  start(): void;
  /** Stops before the next chain, and returns once the check has. */
  stop(): Promise<void>;
}

/**
 * Runs the check of the audit chains (ADR 0075): once when the worker
 * starts, then once a day.
 *
 * What it logs, for whoever watches the logs:
 * - `audit chain broken`, an error, for each chain found broken: the
 *   tenant, the business (or account), why and where. Someone must look;
 *   the chain's head is not saved again until they have;
 * - `audit heads not write-once`, an error, when the bucket for heads does
 *   not have Object Lock on. Nothing is checked or saved until it has;
 * - `audit chain not checked`, a warning, for a chain that could not be
 *   read or saved. It is checked on the next run;
 * - `audit chains checked`, with the counts, after each run.
 *
 * Two workers each run the check. That costs reads, and changes nothing:
 * saving a head twice is allowed, and they save the same head.
 */
export const createChainCheckRunner = (
  options: ChainCheckRunnerOptions,
): ChainCheckRunner => {
  const { check, logger } = options;
  let running = false;
  let loop: Promise<void> | undefined;
  let wake: (() => void) | undefined;
  let stopping = new AbortController();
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
    try {
      const report = await check.run({ signal: stopping.signal });
      for (const problem of report.problems) {
        logger.error('audit chain broken', {
          tenantId: problem.scope.tenantId,
          businessId: problem.scope.businessId,
          reason: problem.reason,
          brokenAt: problem.brokenAt,
        });
      }
      for (const failure of report.failures) {
        logger.warn('audit chain not checked', {
          tenantId: failure.scope.tenantId,
          businessId: failure.scope.businessId,
          err: failure.error,
        });
      }
      logger.info('audit chains checked', {
        chains: report.chains,
        reread: report.reread,
        saved: report.saved,
        broken: report.problems.length,
        notChecked: report.failures.length,
      });
    } catch (err) {
      if (
        isDomainError(err) &&
        err.code === AUDIT_CHECK_ERRORS.HEADS_NOT_WRITE_ONCE
      ) {
        logger.error('audit heads not write-once', { err });
      } else {
        logger.warn('audit chains not checked', { err });
      }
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
          logger.warn('the audit check waits for the migrator', { err });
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
      stopping = new AbortController();
      loop = run();
    },
    stop: async () => {
      running = false;
      stopping.abort();
      wake?.();
      await loop;
      loop = undefined;
    },
  };
};
