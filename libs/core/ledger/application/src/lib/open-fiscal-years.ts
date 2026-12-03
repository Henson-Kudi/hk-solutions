import { planMissingFiscalYears } from '@hk/core/ledger/domain';
import type { LedgerRepository, Today } from './ports';

/**
 * Today's date, as `today` gives it: at once, or once its promise settles
 * (`Today`, ADR 0059).
 */
export const dayOf = async (today: Today): Promise<string> => today();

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
