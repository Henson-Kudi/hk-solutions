import {
  CONTACT_ERRORS,
  newContact,
  numberAccount,
  parseContactFields,
  type Contact,
} from '@hk/core/contacts/domain';
import {
  expectDomainError,
  expectEqual,
  expectTrue,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import { createContacts } from './contacts';
import {
  TEST_CONTACT_RULES,
  createFakeContactsGate,
  createFixedContactProfiles,
  createTestContactChart,
  createTestContactUsage,
} from './in-memory';
import type {
  Actor,
  BusinessScope,
  ContactRepository,
  ContactsUnitOfWork,
} from './ports';

/**
 * What every storage of contacts must do, including keeping businesses
 * apart. Each adapter's test file runs these against itself. Every case
 * starts with empty storage.
 *
 * Every name, number and id here is invented.
 */
export interface ContactsStorageSubject {
  contacts: ContactRepository;
  unitOfWork: ContactsUnitOfWork;
}

type ContactsCase = ConformanceCase<ContactsStorageSubject>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const TENANT = id(0xf001);
const A: BusinessScope = { tenantId: TENANT, businessId: id(0xb001) };
const B: BusinessScope = { tenantId: TENANT, businessId: id(0xb002) };
const C: BusinessScope = { tenantId: id(0xf002), businessId: id(0xb003) };
const T0 = '2026-03-01T09:00:00.000Z';
/** The business's country in the tests, and one abroad without a pack. */
const HOME = TEST_CONTACT_RULES.country;
const ABROAD = 'US';

/** A contact made from fields, as the use cases make one. */
const contact = (n: number, input: Record<string, unknown>): Contact => {
  const fields = parseContactFields(input, TEST_CONTACT_RULES);
  if (!fields.ok) throw fields.error;
  return newContact(id(0xc000 + n), fields.value, T0);
};

/**
 * A full contact: every field filled, personal data in odd characters. It is
 * abroad, where the generic format fills every part of the address.
 */
const full = (): Contact =>
  numberAccount(
    contact(1, {
      kind: 'organisation',
      name: 'Société Généreuse “Ébène” 漢',
      roles: ['customer', 'supplier', 'employee'],
      phones: [
        { number: '+237 677 23 45 12', label: 'Shop', whatsapp: true },
        { number: '+237 699 00 00 01' },
      ],
      emails: ['orders@example.test'],
      country: ABROAD,
      address: {
        line1: 'Rue 1.234, Ébène',
        line2: 'Immeuble “Soleil”, 3ᵉ étage',
        area: 'Quartier 漢',
        city: 'Example City',
        region: 'Region',
        postalCode: '00000',
        poBox: '1234',
      },
      attention: 'Accounts — Mme Example',
      taxIds: [{ key: 'tax_number', value: 'M0123' }],
      notes: 'Pays on Fridays.\nAsk for the manager. 😀',
      kyc: {
        documentType: 'passport',
        documentNumber: 'P1234',
        issuedOn: '2020-01-01',
        expiresOn: '2030-01-01',
        documentFileIds: ['file-1'],
        photoFileId: 'file-2',
      },
    }),
    'customer',
    '4111-00001',
  );

const inA = <T>(
  { unitOfWork }: ContactsStorageSubject,
  action: () => Promise<T>,
): Promise<T> => unitOfWork.tenant(A, action);

export const contactRepositoryConformance: readonly ContactsCase[] = [
  {
    name: 'a stored contact is read back exactly, every field and every time',
    run: async (subject) => {
      const stored = full();
      await inA(subject, async () => {
        expectEqual(await subject.contacts.findById(stored.id), null, 'before');
        await subject.contacts.insert(stored);
        expectEqual(
          await subject.contacts.findById(stored.id),
          stored,
          'after',
        );
      });
    },
  },
  {
    name: 'a saved change comes back at the next version',
    run: async (subject) => {
      const stored = full();
      await inA(subject, () => subject.contacts.insert(stored));
      const changed: Contact = {
        ...stored,
        address: { line1: 'Rue 2', city: 'Other City' },
        status: 'ARCHIVED',
        accounts: stored.accounts.map((account) =>
          account.role === 'supplier'
            ? {
                ...account,
                number: '4011-00007',
                collectiveAccountId: id(0xa1),
              }
            : account,
        ),
        fieldTimes: {
          ...stored.fieldTimes,
          address: '2026-03-02T00:00:00.000Z',
        },
      };
      await inA(subject, async () => {
        const saved = await subject.contacts.update(changed);
        expectEqual(saved, { ...changed, version: 2 }, 'returned');
        expectEqual(
          await subject.contacts.findById(stored.id),
          { ...changed, version: 2 },
          'read',
        );
      });
    },
  },
  {
    name: 'contacts are listed by name, without case or accents, then id, a page at a time',
    run: async (subject) => {
      const names = ['bisi', 'Émile', 'ada', 'Ada', 'Zoe'];
      await inA(subject, async () => {
        for (const [n, name] of names.entries()) {
          await subject.contacts.insert(
            contact(n + 10, { name, roles: ['customer'] }),
          );
        }
      });
      const page = (
        after: { nameKey: string; id: string } | null,
        limit: number,
      ) => inA(subject, () => subject.contacts.list({ after, limit }));
      const first = await page(null, 3);
      expectEqual(
        first.map((item) => item.name),
        ['ada', 'Ada', 'bisi'],
        'first page',
      );
      const last = first[2] as Contact;
      expectEqual(
        (await page({ nameKey: 'bisi', id: last.id }, 3)).map(
          (item) => item.name,
        ),
        ['Émile', 'Zoe'],
        'second page',
      );
    },
  },
  {
    name: 'contacts are kept to a status, a role, or words in the name',
    run: async (subject) => {
      await inA(subject, async () => {
        await subject.contacts.insert(
          contact(1, { name: 'Kemi Stores', roles: ['customer'] }),
        );
        await subject.contacts.insert(
          contact(2, { name: 'Kemi Supplies', roles: ['supplier'] }),
        );
        await subject.contacts.insert({
          ...contact(3, { name: 'Old Kemi', roles: ['customer'] }),
          status: 'ARCHIVED',
        });
      });
      const names = (query: Parameters<ContactRepository['list']>[0]) =>
        inA(subject, async () =>
          (await subject.contacts.list(query)).map((item) => item.name),
        );
      expectEqual(
        await names({ status: 'ACTIVE', limit: 10 }),
        ['Kemi Stores', 'Kemi Supplies'],
        'active',
      );
      expectEqual(
        await names({ role: 'customer', limit: 10 }),
        ['Kemi Stores', 'Old Kemi'],
        'customers',
      );
      expectEqual(
        await names({ search: 'kemi st', limit: 10 }),
        ['Kemi Stores'],
        'search',
      );
    },
  },
  {
    name: 'matches are found by phone, email, registration number or name key',
    run: async (subject) => {
      await inA(subject, async () => {
        await subject.contacts.insert(full());
        await subject.contacts.insert(
          contact(2, {
            name: 'Bisi',
            roles: ['customer'],
            emails: ['bisi@example.test'],
          }),
        );
        await subject.contacts.insert(
          contact(3, { name: 'Nobody', roles: ['customer'] }),
        );
      });
      const ids = (query: Parameters<ContactRepository['findMatches']>[0]) =>
        inA(subject, async () =>
          (await subject.contacts.findMatches(query))
            .map((item) => item.id)
            .sort(),
        );
      const none = { phoneNumbers: [], emails: [], taxIds: [], nameKey: '' };
      expectEqual(
        await ids({ ...none, phoneNumbers: ['+237699000001'] }),
        [id(0xc001)],
        'phone',
      );
      expectEqual(
        await ids({ ...none, emails: ['bisi@example.test'] }),
        [id(0xc002)],
        'email',
      );
      expectEqual(
        await ids({ ...none, taxIds: ['tax_number:M0123'] }),
        [id(0xc001)],
        'tax id',
      );
      expectEqual(
        await ids({ ...none, nameKey: 'nobody' }),
        [id(0xc003)],
        'name',
      );
      expectEqual(await ids(none), [], 'nothing asked');
    },
  },
  {
    name: 'account sequences count up with no gap, each role on its own, and prefixes are kept',
    run: async (subject) => {
      await inA(subject, async () => {
        expectEqual(
          [
            await subject.contacts.nextAccountSequence('customer'),
            await subject.contacts.nextAccountSequence('customer'),
            await subject.contacts.nextAccountSequence('supplier'),
          ],
          [1, 2, 1],
          'sequences',
        );
        expectEqual(
          await subject.contacts.getAccountPrefix('customer'),
          null,
          'no prefix',
        );
        await subject.contacts.setAccountPrefix('customer', 'CLI');
        expectEqual(
          await subject.contacts.getAccountPrefix('customer'),
          'CLI',
          'set',
        );
        expectEqual(
          await subject.contacts.getAccountPrefix('supplier'),
          null,
          'other role',
        );
        await subject.contacts.setAccountPrefix('customer', null);
        expectEqual(
          await subject.contacts.getAccountPrefix('customer'),
          null,
          'cleared',
        );
      });
    },
  },
];

/** What every storage refuses. */
export const contactRepositoryFailureConformance: readonly ContactsCase[] = [
  {
    name: 'a second contact with the same id is refused',
    run: async (subject) => {
      await inA(subject, () => subject.contacts.insert(full()));
      await expectDomainError(
        () => inA(subject, () => subject.contacts.insert(full())),
        CONTACT_ERRORS.ID_TAKEN,
      );
    },
  },
  {
    name: 'a change from a stale version, or to a contact that is not there, is refused',
    run: async (subject) => {
      const stored = full();
      await inA(subject, () => subject.contacts.insert(stored));
      await inA(subject, () =>
        subject.contacts.update({ ...stored, attention: 'A' }),
      );
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.contacts.update({ ...stored, attention: 'B' }),
          ),
        CONTACT_ERRORS.CHANGED_MEANWHILE,
      );
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.contacts.update(
              contact(9, { name: 'X', roles: ['customer'] }),
            ),
          ),
        CONTACT_ERRORS.CHANGED_MEANWHILE,
      );
      expectEqual(
        (await inA(subject, () => subject.contacts.findById(stored.id)))
          ?.attention,
        'A',
        'the first change',
      );
    },
  },
  {
    name: 'an auxiliary account number is never on two contacts',
    run: async (subject) => {
      await inA(subject, () => subject.contacts.insert(full()));
      const other = numberAccount(
        contact(2, { name: 'Other', roles: ['customer'] }),
        'customer',
        '4111-00001',
      );
      let refused = false;
      try {
        await inA(subject, () => subject.contacts.insert(other));
      } catch {
        refused = true;
      }
      expectTrue(refused, 'refused');
      expectEqual(
        await inA(subject, () => subject.contacts.findById(other.id)),
        null,
        'not stored',
      );
    },
  },
  {
    name: 'one business never sees or changes another’s contacts, sequences or prefixes',
    run: async (subject) => {
      const stored = full();
      await inA(subject, async () => {
        await subject.contacts.insert(stored);
        await subject.contacts.nextAccountSequence('customer');
        await subject.contacts.setAccountPrefix('customer', 'CLI');
      });
      for (const other of [B, C]) {
        await subject.unitOfWork.tenant(other, async () => {
          expectEqual(await subject.contacts.findById(stored.id), null, 'find');
          expectEqual(await subject.contacts.list({ limit: 10 }), [], 'list');
          expectEqual(
            await subject.contacts.findMatches({
              phoneNumbers: ['+237677234512'],
              emails: ['orders@example.test'],
              taxIds: ['tax_number:M0123'],
              nameKey: 'societe genereuse ebene',
            }),
            [],
            'matches',
          );
          expectEqual(
            await subject.contacts.nextAccountSequence('customer'),
            1,
            'sequence',
          );
          expectEqual(
            await subject.contacts.getAccountPrefix('customer'),
            null,
            'prefix',
          );
          // The same number in another business is that business's own.
          await subject.contacts.insert({
            ...stored,
            id: id(other === B ? 0xc0b : 0xc0c),
          });
        });
        await expectDomainError(
          () =>
            subject.unitOfWork.tenant(other, () =>
              subject.contacts.update({ ...stored, attention: 'X' }),
            ),
          CONTACT_ERRORS.CHANGED_MEANWHILE,
        );
      }
      expectEqual(
        await inA(subject, () => subject.contacts.findById(stored.id)),
        stored,
        'A',
      );
    },
  },
  {
    name: 'a unit of work that fails leaves nothing behind: no contact, no number used',
    run: async (subject) => {
      try {
        await inA(subject, async () => {
          await subject.contacts.nextAccountSequence('customer');
          await subject.contacts.insert(full());
          await subject.contacts.setAccountPrefix('supplier', 'SUP');
          throw new Error('stop');
        });
      } catch {
        // The failure is the point.
      }
      await inA(subject, async () => {
        expectEqual(
          await subject.contacts.findById(full().id),
          null,
          'contact',
        );
        expectEqual(
          await subject.contacts.nextAccountSequence('customer'),
          1,
          'sequence',
        );
        expectEqual(
          await subject.contacts.getAccountPrefix('supplier'),
          null,
          'prefix',
        );
      });
    },
  },
  {
    name: 'contacts cannot be reached outside a unit of work',
    run: async (subject) => {
      await inA(subject, () => subject.contacts.insert(full()));
      expectTrue(
        (await inA(subject, () => subject.contacts.findById(full().id))) !==
          null,
        'found inside',
      );
      let refused = 0;
      for (const action of [
        () => subject.contacts.findById(full().id),
        () => subject.contacts.list({ limit: 1 }),
        () => subject.contacts.nextAccountSequence('customer'),
      ]) {
        try {
          await action();
        } catch {
          refused += 1;
        }
      }
      expectEqual(refused, 3, 'refused');
    },
  },
];

// ── The offline use cases, on every storage ─────────────────────────────────

const OWNER: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };

/**
 * Runs the use cases that work offline through a fixed story, and returns
 * what they answered. Every storage must give CONTACTS_PARITY_TRANSCRIPT:
 * the answer on a phone is the answer on the server.
 */
export const runContactsParityScenario = async (
  subject: ContactsStorageSubject,
): Promise<string[]> => {
  const service = createContacts({
    ...subject,
    profiles: createFixedContactProfiles(),
    chart: createTestContactChart(),
    usage: createTestContactUsage(),
    gate: createFakeContactsGate(),
  });
  const on = { scope: A, actor: OWNER };
  const transcript: string[] = [];
  const show = (contact: Contact): string =>
    [
      contact.name,
      contact.roles.join('+'),
      contact.accounts.map((account) => account.number ?? 'pending').join('+'),
      contact.phones.map((phone) => phone.number).join('+'),
      contact.country,
      contact.address?.city ?? '-',
      `v${contact.version}`,
    ].join(' | ');

  const kemi = await service.createContact({
    ...on,
    contactId: id(0xc101),
    fields: {
      name: 'Kemi Stores',
      roles: ['customer'],
      phones: [{ number: '677 23 45 12' }],
    },
    occurredAt: '2026-03-01T09:00:00Z',
  });
  transcript.push(`created: ${show(kemi)}`);
  // The same command again.
  const again = await service.createContact({
    ...on,
    contactId: id(0xc101),
    fields: {
      name: 'Kemi Stores',
      roles: ['customer'],
      phones: [{ number: '677 23 45 12' }],
    },
    occurredAt: '2026-03-01T09:00:00Z',
  });
  transcript.push(`created again: ${show(again)}`);
  await service.createContact({
    ...on,
    contactId: id(0xc102),
    // Abroad: its number, typed the local way, is its own country's.
    fields: {
      name: 'Bisi Trading',
      roles: ['customer', 'supplier'],
      country: ABROAD,
      phones: [{ number: '(202) 555-0100' }],
      address: { line1: '1 Example Road', postalCode: '00000' },
    },
    occurredAt: '2026-03-01T09:05:00Z',
  });
  // Two devices edit Kemi; the later edit arrives first.
  const late = await service.updateContact({
    ...on,
    contactId: id(0xc101),
    changes: {
      address: { line1: 'Rue 1', city: 'Douala' },
      roles: ['customer', 'supplier'],
    },
    occurredAt: '2026-03-01T11:00:00Z',
  });
  transcript.push(
    `edited at 11:00: ${show(late.contact)} | changed ${late.changed.join(',')}`,
  );
  const early = await service.updateContact({
    ...on,
    contactId: id(0xc101),
    changes: {
      address: { line1: 'Rue 9', city: 'Yaoundé' },
      notes: 'From the other device',
    },
    occurredAt: '2026-03-01T10:00:00Z',
  });
  transcript.push(
    `edited at 10:00: ${show(early.contact)} | changed ${early.changed.join(',')} | overruled ${early.overruled.join(',')}`,
  );
  const duplicates = await service.findPossibleDuplicates({
    ...on,
    fields: { name: 'KEMI stores', phones: [{ number: '+237 677 234 512' }] },
  });
  transcript.push(
    `duplicates: ${duplicates.map((item) => `${item.contactId.slice(-4)} ${item.reasons.join('+')}`).join('; ')}`,
  );
  const list = await service.listContacts({ ...on, role: 'supplier' });
  transcript.push(`suppliers: ${list.map((item) => item.name).join(', ')}`);
  const got = await service.getContact({ ...on, contactId: id(0xc102) });
  transcript.push(`got: ${show(got)}`);
  return transcript;
};

/** What runContactsParityScenario answers on every storage. */
export const CONTACTS_PARITY_TRANSCRIPT: readonly string[] = [
  `created: Kemi Stores | customer | 4111-00001 | +237677234512 | ${HOME} | - | v1`,
  // The same command again gives the contact it made.
  `created again: Kemi Stores | customer | 4111-00001 | +237677234512 | ${HOME} | - | v1`,
  // Becoming a supplier opens a supplier account with its own number.
  `edited at 11:00: Kemi Stores | customer+supplier | 4111-00001+4011-00002 | +237677234512 | ${HOME} | Douala | v2 | changed roles,address`,
  // The earlier edit arrives later: its address loses to 11:00's, its notes stand.
  `edited at 10:00: Kemi Stores | customer+supplier | 4111-00001+4011-00002 | +237677234512 | ${HOME} | Douala | v3 | changed notes | overruled address`,
  'duplicates: c101 phone+name',
  'suppliers: Bisi Trading, Kemi Stores',
  `got: Bisi Trading | customer+supplier | 4111-00002+4011-00001 | +12025550100 | ${ABROAD} | - | v1`,
];
