import { z } from 'zod';
import {
  createEventCatalog,
  defineEvent,
  localDateSchema,
  uuidSchema,
} from './events';

/**
 * What core tells the other services (ADR 0113).
 */

const text = z.string().min(1).max(200);

/**
 * A journal was posted in a business's books. Sent once for every journal,
 * whatever made it: a product's event, a journal entered by hand, a
 * reversal, opening balances, a revaluation and the others. The journal and
 * this event are committed together, or neither is.
 *
 * A product finds its own journals by `source`: the product, the document
 * and the id of the event it sent. The lines and amounts are not in it: a
 * product that needs them reads the journal from core.
 */
export const coreJournalPosted = defineEvent({
  topic: 'core.journal.posted',
  version: 1,
  schema: z
    .object({
      journalId: uuidSchema,
      /** From the business's sequence for the journal type: "SALES-000042". */
      number: text,
      /** "SALES", "GENERAL", "OPENING"…: read as text, as more may come. */
      journalType: text,
      /** The date it counts in the books. */
      postingDate: localDateSchema,
      /** The date on the document it came from. */
      documentDate: localDateSchema,
      periodId: uuidSchema,
      /** The document's currency, ISO 4217. */
      currency: z.string().regex(/^[A-Z]{3}$/, 'must be an ISO 4217 code'),
      source: z
        .object({
          /** The product that sent the event, or "core". */
          product: text,
          /** "sales.invoice", or "journal.manual" for one entered by hand. */
          documentType: text,
          documentId: text,
          /** The event's id, or the request id of something done in core. */
          eventId: text,
        })
        .strict(),
      /** The journal this one reverses, or null. */
      reversalOf: uuidSchema.nullable(),
    })
    .strict(),
});

/** Every event core sends, for its consumers' catalogs. */
export const coreEvents = createEventCatalog([coreJournalPosted]);
