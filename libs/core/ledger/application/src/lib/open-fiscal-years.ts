import { planMissingFiscalYears } from '@hk/core/ledger/domain';
import { DomainError } from '@hk/platform/universal';
import type { LedgerRepository, Today } from './ports';

/**
 * Today's date, as `today` gives it (`Today`, ADR 0059).
 *
 * THIS IS THE CONTRACT ONLY: an answer given as a promise is not waited
 * for yet. Its tests are merged first and it is built in the next PR.
 */
export const dayOf = async (today: Today): Promise<string> => {
  const day = today();
  if (typeof day !== 'string') {
    // Not waited for, and not left to fail unheard either.
    day.catch(() => undefined);
    throw new DomainError('LEDGER_NOT_IMPLEMENTED', 'Not built yet.', {
      kind: 'invariant',
    });
  }
  return day;
};

/**
 * Opens the fiscal years a posting dated `date` needs, when they follow
 * the last one (ADR 0053). Called inside the posting's unit of work, and
 * BEFORE the posting takes the calendar for reading: a year is opened with
 * the calendar held for writing, and nothing may hold it for reading and
 * then ask to write.
 *
 * Without `today` nothing is opened.
 */
export const openMissingFiscalYears = async (
  deps: {
    ledger: LedgerRepository;
    newId: () => string;
    today?: Today;
  },
  date: unknown,
): Promise<void> => {
  const { ledger, newId } = deps;
  if (!deps.today) return;
  const today = await dayOf(deps.today);
  // Looked at first without the lock, and without using an id: nearly
  // every posting has its period already.
  const missing = planMissingFiscalYears(await ledger.listFiscalYears(), {
    date,
    today,
    newId: () => '',
  });
  if (missing.length === 0) return;

  // Waits for every posting under way, and for another opening the same year.
  await ledger.lockCalendar('write');
  // Read again: another posting may have opened it while this one waited.
  const plans = planMissingFiscalYears(await ledger.listFiscalYears(), {
    date,
    today,
    newId,
  });
  for (const plan of plans) {
    await ledger.insertFiscalYear(plan.fiscalYear, plan.periods);
  }
};
