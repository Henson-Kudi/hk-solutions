import type { JournalDraft, JournalEntry } from '@hk/core/ledger/domain';
import type { LedgerRepository } from './ports';

/**
 * Gives a planned journal its id and its number, stores it, and reads it
 * back as storage holds it. Called inside a unit of work, so the number is
 * given back if anything after it fails.
 */
export const storeJournal = async (
  ledger: LedgerRepository,
  newId: () => string,
  draft: JournalDraft,
): Promise<JournalEntry> => {
  const entry: JournalEntry = {
    ...draft,
    id: newId(),
    number: await ledger.nextJournalNumber(draft.journalType),
    status: 'POSTED',
  };
  await ledger.insertJournal(entry);
  return (await ledger.findJournal(entry.id)) ?? entry;
};
