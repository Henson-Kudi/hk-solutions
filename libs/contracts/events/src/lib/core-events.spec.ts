import { coreEvents, coreJournalPosted } from './core-events';
import { EVENT_VERSION_HEADER, type WireEvent } from './events';

/** Every id and number here is invented. */
const JOURNAL = '018f2c3a-7b1e-7000-8000-000000000101';
const ORIGINAL = '018f2c3a-7b1e-7000-8000-000000000102';
const PERIOD = '018f2c3a-7b1e-7000-8000-000000000103';

const posted = {
  journalId: JOURNAL,
  number: 'SALES-000042',
  journalType: 'SALES',
  postingDate: '2026-03-31',
  documentDate: '2026-03-30',
  periodId: PERIOD,
  currency: 'XAF',
  source: {
    product: 'sales',
    documentType: 'sales.invoice',
    documentId: 'INV-42',
    eventId: '018f2c3a-7b1e-7000-8000-000000000104',
  },
  reversalOf: null,
};

const delivered = (created: {
  topic: string;
  payload: unknown;
  headers: Record<string, string>;
}): WireEvent => ({
  id: '018f2c3a-7b1e-7000-8000-000000000001',
  tenantId: '018f2c3a-7b1e-7000-8000-00000000000a',
  businessId: '018f2c3a-7b1e-7000-8000-0000000000a1',
  occurredAt: '2026-03-31T10:00:00.000Z',
  ...created,
});

describe('core.journal.posted', () => {
  it('is version 1 of core.journal.posted, in core’s catalog', () => {
    expect(coreJournalPosted.topic).toBe('core.journal.posted');
    expect(coreJournalPosted.version).toBe(1);
    expect(coreEvents.topics()).toEqual(['core.journal.posted']);
    expect(coreEvents.get('core.journal.posted', 1)).toBe(coreJournalPosted);
  });

  it('travels and is read back as it was sent', () => {
    const created = coreJournalPosted.create(posted);
    expect(created.headers[EVENT_VERSION_HEADER]).toBe('1');
    const read = coreEvents.parse(delivered(created));
    expect(read.ok && read.value.payload).toEqual(posted);
  });

  it('carries the journal a reversal reverses', () => {
    const reversal = {
      ...posted,
      number: 'GENERAL-000007',
      journalType: 'GENERAL',
      source: {
        product: 'core',
        documentType: 'journal.manual',
        documentId: 'reversal-1',
        eventId: 'reversal-1',
      },
      reversalOf: ORIGINAL,
    };
    const read = coreJournalPosted.parse(
      delivered(coreJournalPosted.create(reversal)),
    );
    expect(read.ok && read.value.payload.reversalOf).toBe(ORIGINAL);
  });

  it('carries no lines and no amounts: a field it does not know is refused', () => {
    expect(() =>
      coreJournalPosted.create({ ...posted, total: '1500' } as typeof posted),
    ).toThrow(expect.objectContaining({ code: 'EVENT_PAYLOAD_INVALID' }));
    expect(() =>
      coreJournalPosted.create({
        ...posted,
        source: { ...posted.source, amount: '1500' },
      } as typeof posted),
    ).toThrow(expect.objectContaining({ code: 'EVENT_PAYLOAD_INVALID' }));
  });

  it.each([
    ['a journal id that is not a UUID', { journalId: 'J-1' }],
    ['no number', { number: '' }],
    ['a posting date that is not a date', { postingDate: '31/03/2026' }],
    ['a currency that is not ISO 4217', { currency: 'xaf' }],
    ['a reversal of something that is not a UUID', { reversalOf: 'J-0' }],
    ['no reversalOf at all', { reversalOf: undefined }],
  ])('refuses %s', (_name, change) => {
    expect(() =>
      coreJournalPosted.create({ ...posted, ...change } as typeof posted),
    ).toThrow(expect.objectContaining({ code: 'EVENT_PAYLOAD_INVALID' }));
  });
});
