import type { Result } from '@hk/platform/universal';
import type { JournalDraft, JournalEntry, LedgerContext } from './journal';
import { notImplemented } from './not-implemented';

/**
 * Reversing a journal.
 *
 * A posted journal is never changed or removed. To undo it, a second
 * journal is posted with every line on the other side. The two together
 * leave every account as it was, and the history shows both.
 */

/**
 * Plans the journal that reverses another.
 *
 * A journal is reversed once. A reversal is not itself reversed: the
 * original is posted again instead, so the trail stays readable. The
 * reversal is dated on or after the journal it reverses, and is checked as
 * any journal is: its date must be open and its accounts still usable.
 */
export const planReversal: (
  journal: JournalEntry,
  input: {
    postingDate: unknown;
    /** The id of the request to reverse, so asking twice reverses once. */
    eventId: string;
    /** From the ledger: the journal that already reverses this one, if any. */
    reversedBy: string | null;
  },
  context: LedgerContext,
) => Result<JournalDraft> = () => notImplemented();
