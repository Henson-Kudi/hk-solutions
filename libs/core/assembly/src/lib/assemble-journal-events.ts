import { coreJournalPosted } from '@hk/contracts/events';
import type { LedgerEvents } from '@hk/core/ledger/application';
import type { CoreTables } from '@hk/core/schema';
import { requireTenantTransaction } from '@hk/platform/db';
import { createOutbox } from '@hk/platform/outbox';
import type { Clock } from '@hk/platform/universal';

/**
 * Announces each journal on core's outbox (ADR 0113). The ledger calls it
 * inside its unit of work, right after the journal is stored, so the row is
 * written in the same transaction: kept with the journal, or given back
 * with it. The outbox takes the tenant and business from the tenant
 * context; core's worker relays the row once it is committed (ADR 0072).
 *
 * Each field is copied by name, so the lines and amounts never reach the
 * event, and the contract refuses anything it does not know.
 */
export const createJournalEvents = (options: {
  tables: CoreTables;
  clock: Clock;
}): LedgerEvents => {
  const outbox = createOutbox({
    table: options.tables.outbox,
    clock: options.clock,
  });
  return {
    journalPosted: async (journal) => {
      await outbox.append(
        requireTenantTransaction(),
        coreJournalPosted.create({
          journalId: journal.id,
          number: journal.number,
          journalType: journal.journalType,
          postingDate: journal.postingDate,
          documentDate: journal.documentDate,
          periodId: journal.periodId,
          currency: journal.currency,
          source: {
            product: journal.source.product,
            documentType: journal.source.documentType,
            documentId: journal.source.documentId,
            eventId: journal.source.eventId,
          },
          reversalOf: journal.reversalOf ?? null,
        }),
      );
    },
  };
};
