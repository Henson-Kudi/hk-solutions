import {
  Decimal,
  DomainError,
  err,
  parseLocalDate,
  type Result,
  type DomainErrorKind,
} from '@hk/platform/universal';
import { LEDGER_ERRORS } from './errors';
import {
  validateJournal,
  type JournalDraft,
  type JournalEntry,
  type LedgerContext,
} from './journal';
import { judgePostingDate } from './periods';

/**
 * Reversing a journal.
 *
 * A posted journal is never changed or removed. To undo it, a second
 * journal is posted with every line on the other side. The two together
 * leave every account as it was, and the history shows both.
 */

const failure = (
  code: string,
  message: string,
  details?: Record<string, string | number | boolean | null>,
  kind: DomainErrorKind = 'validation',
): DomainError => new DomainError(code, message, { kind, details });

/**
 * Plans the journal that reverses another.
 *
 * A journal is reversed once. A reversal is not itself reversed: the
 * original is posted again instead, so the trail stays readable. The
 * reversal is dated on or after the journal it reverses, and is checked as
 * any journal is: its date must be open and its accounts still usable.
 */
export const planReversal = (
  journal: JournalEntry,
  input: {
    postingDate: unknown;
    /** The id of the request to reverse, so asking twice reverses once. */
    eventId: string;
    /** From the ledger: the journal that already reverses this one, if any. */
    reversedBy: string | null;
  },
  context: LedgerContext,
): Result<JournalDraft> => {
  const invalid = (reason: string) =>
    err(
      failure(
        LEDGER_ERRORS.REVERSAL_INVALID,
        'The journal cannot be reversed this way.',
        { reason },
      ),
    );
  if (input.reversedBy !== null) {
    return err(
      failure(
        LEDGER_ERRORS.ALREADY_REVERSED,
        'This journal has already been reversed.',
        undefined,
        'conflict',
      ),
    );
  }
  if (journal.reversalOf !== undefined) return invalid('is_a_reversal');

  const date =
    typeof input.postingDate === 'string'
      ? parseLocalDate(input.postingDate)
      : null;
  if (!date || !date.ok) return invalid('date_invalid');
  if (date.value < journal.postingDate) return invalid('before_original');
  if (typeof input.eventId !== 'string' || input.eventId.trim() === '') {
    return invalid('event_missing');
  }

  const period = judgePostingDate(date.value, context).period;
  const draft: JournalDraft = {
    journalType: journal.journalType,
    postingDate: date.value,
    documentDate: journal.documentDate,
    periodId: period?.id ?? '',
    source: {
      product: 'core',
      documentType: 'journal.reversal',
      documentId: journal.id,
      eventId: input.eventId,
    },
    currency: journal.currency,
    exchangeRate: journal.exchangeRate,
    lines: journal.lines.map((line) => ({
      ...line,
      debit: line.credit,
      credit: line.debit,
      amountTxn: Decimal.from(line.amountTxn).negated().toString(),
    })),
    reversalOf: journal.id,
  };
  return validateJournal(draft, context);
};
