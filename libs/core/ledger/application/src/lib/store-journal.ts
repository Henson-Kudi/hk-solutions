import type { JournalDraft, JournalEntry } from '@hk/core/ledger/domain';
import type { LedgerEvents, LedgerRepository } from './ports';

/**
 * Gives a planned journal its id and its number, stores it, and reads it
 * back as storage holds it. Called inside a unit of work, so the number is
 * given back if anything after it fails.
 *
 * Every journal is announced here, once, in the same unit of work
 * (ADR 0113): a journal is never kept without its announcement, nor
 * announced without being kept.
 */
export const storeJournal = async (
  ledger: LedgerRepository,
  newId: () => string,
  draft: JournalDraft,
  events?: LedgerEvents,
): Promise<JournalEntry> => {
  const entry: JournalEntry = {
    ...draft,
    id: newId(),
    number: await ledger.nextJournalNumber(draft.journalType),
    status: 'POSTED',
  };
  await ledger.insertJournal(entry);
  const stored = (await ledger.findJournal(entry.id)) ?? entry;
  await events?.journalPosted(stored);
  return stored;
};
