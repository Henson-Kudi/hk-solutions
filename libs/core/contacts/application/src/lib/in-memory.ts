import {
  CONTACT_ERRORS,
  nameKeyOf,
  type AccountRole,
  type CollectiveCandidate,
  type Contact,
  type ContactRole,
  type ContactRules,
} from '@hk/core/contacts/domain';
import {
  COUNTRY_CODES,
  GENERIC_ADDRESS_FORMAT,
  type AddressFormat,
} from '@hk/country-packs/kernel';
import { DomainError, localizedText } from '@hk/platform/universal';
import type {
  Actor,
  BusinessGate,
  BusinessScope,
  ContactChart,
  ContactLedger,
  ContactProfiles,
  ContactRepository,
  ContactUsage,
  ContactsAudit,
  ContactsAuditEvent,
  ContactsUnitOfWork,
} from './ports';

/**
 * In-memory storage for contacts, and stand-ins for what they ask of other
 * parts of the system. For tests.
 *
 * It keeps the same walls the database does: contacts are reached only
 * inside `unitOfWork.tenant`, a unit of work that fails leaves nothing
 * behind, and what the table's indexes refuse is refused here.
 */

const keyOf = (scope: BusinessScope): string =>
  `${scope.tenantId}/${scope.businessId}`;

/** Contacts in the order every storage lists them: by name key, then id. */
export const byName = (a: Contact, b: Contact): number => {
  const left = `${nameKeyOf(a.name)}\u0000${a.id}`;
  const right = `${nameKeyOf(b.name)}\u0000${b.id}`;
  return left < right ? -1 : left > right ? 1 : 0;
};

interface Book {
  contacts: Contact[];
  sequences: Partial<Record<AccountRole, number>>;
  prefixes: Partial<Record<AccountRole, string>>;
}

export interface InMemoryContactsStore {
  contacts: ContactRepository;
  unitOfWork: ContactsUnitOfWork;
}

export const createInMemoryContactsStore = (): InMemoryContactsStore => {
  let books: Record<string, Book> = {};
  let place: BusinessScope | null = null;

  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

  const here = (what: string): Book => {
    if (!place) {
      throw new DomainError(
        'TRANSACTION_MISSING',
        `${what} was used outside a unit of work.`,
        { kind: 'invariant' },
      );
    }
    return (books[keyOf(place)] ??= {
      contacts: [],
      sequences: {},
      prefixes: {},
    });
  };

  const numberTaken = (book: Book, contact: Contact): boolean =>
    contact.accounts.some(
      (account) =>
        account.number !== null &&
        book.contacts.some(
          (other) =>
            other.id !== contact.id &&
            other.accounts.some((mine) => mine.number === account.number),
        ),
    );

  const contacts: ContactRepository = {
    findById: async (contactId) =>
      copy(
        here('findById').contacts.find((contact) => contact.id === contactId) ??
          null,
      ),
    list: async (query) => {
      const after = query.after ?? null;
      return copy(
        here('list')
          .contacts.filter(
            (contact) =>
              (query.status === undefined || contact.status === query.status) &&
              (query.role === undefined ||
                contact.roles.includes(query.role as ContactRole)) &&
              (query.search === undefined ||
                nameKeyOf(contact.name).includes(query.search)) &&
              (after === null ||
                `${nameKeyOf(contact.name)}\u0000${contact.id}` >
                  `${after.nameKey}\u0000${after.id}`),
          )
          .sort(byName)
          .slice(0, query.limit),
      );
    },
    findMatches: async (query) =>
      copy(
        here('findMatches')
          .contacts.filter(
            (contact) =>
              contact.phones.some((phone) =>
                query.phoneNumbers.includes(phone.number),
              ) ||
              contact.emails.some((email) => query.emails.includes(email)) ||
              contact.taxIds.some((taxId) =>
                query.taxIds.includes(`${taxId.key}:${taxId.value}`),
              ) ||
              (query.nameKey !== '' &&
                nameKeyOf(contact.name) === query.nameKey),
          )
          .sort(byName),
      ),
    insert: async (contact) => {
      const book = here('insert');
      if (book.contacts.some((other) => other.id === contact.id)) {
        throw new DomainError(
          CONTACT_ERRORS.ID_TAKEN,
          'Another contact has this id.',
          {
            kind: 'conflict',
          },
        );
      }
      if (numberTaken(book, contact)) {
        throw new DomainError(
          'CONTACTS_NUMBER_TAKEN',
          'The account number is taken.',
          {
            kind: 'invariant',
          },
        );
      }
      book.contacts.push({ ...copy(contact), version: 1 });
    },
    update: async (contact) => {
      const book = here('update');
      const at = book.contacts.findIndex((other) => other.id === contact.id);
      const current = book.contacts[at];
      if (!current || current.version !== contact.version) {
        throw new DomainError(
          CONTACT_ERRORS.CHANGED_MEANWHILE,
          'It was changed by someone else. Read it again and retry.',
          { kind: 'conflict' },
        );
      }
      if (numberTaken(book, contact)) {
        throw new DomainError(
          'CONTACTS_NUMBER_TAKEN',
          'The account number is taken.',
          {
            kind: 'invariant',
          },
        );
      }
      const saved = { ...copy(contact), version: current.version + 1 };
      book.contacts[at] = saved;
      return copy(saved);
    },
    nextAccountSequence: async (role) => {
      const book = here('nextAccountSequence');
      const next = (book.sequences[role] ?? 0) + 1;
      book.sequences[role] = next;
      return next;
    },
    getAccountPrefix: async (role) =>
      here('getAccountPrefix').prefixes[role] ?? null,
    setAccountPrefix: async (role, prefix) => {
      const book = here('setAccountPrefix');
      if (prefix === null) delete book.prefixes[role];
      else book.prefixes[role] = prefix;
    },
  };

  const unitOfWork: ContactsUnitOfWork = {
    tenant: async (scope, action) => {
      if (place) {
        if (keyOf(place) !== keyOf(scope)) {
          throw new DomainError(
            'TRANSACTION_KIND_MISMATCH',
            'A unit of work for another business is already open.',
            { kind: 'invariant' },
          );
        }
        return action();
      }
      const before = copy(books);
      place = scope;
      try {
        return await action();
      } catch (error) {
        // Like a transaction: nothing the failed action did remains.
        books = before;
        throw error;
      } finally {
        place = null;
      }
    },
  };

  return { contacts, unitOfWork };
};

/**
 * A made-up way of writing an address, FOR TESTS, for the first pack's
 * country: a street line, a district, a required city and a region from a
 * list. Every other country writes the generic way.
 */
export const TEST_ADDRESS_FORMAT: AddressFormat = {
  lines: [
    [{ part: 'line1', label: localizedText('Street', 'Rue'), required: false }],
    [
      {
        part: 'area',
        label: localizedText('District', 'Quartier'),
        required: false,
      },
    ],
    [{ part: 'city', label: localizedText('City', 'Ville'), required: true }],
    [
      {
        part: 'region',
        label: localizedText('Region', 'Région'),
        required: false,
        options: [
          { key: 'north', label: localizedText('North', 'Nord') },
          { key: 'south', label: localizedText('South', 'Sud') },
        ],
      },
    ],
  ],
};

const TEST_FORMATS = new Map<string, AddressFormat>([
  [COUNTRY_CODES[0], TEST_ADDRESS_FORMAT],
]);

/** The made-up rules for tests: the first pack's country, two documents. */
export const TEST_CONTACT_RULES: ContactRules = {
  country: COUNTRY_CODES[0],
  documentTypes: ['national_id', 'passport'],
  addressFormat: (country) =>
    TEST_FORMATS.get(country) ?? GENERIC_ADDRESS_FORMAT,
};

export const createFixedContactProfiles = (
  rules: ContactRules = TEST_CONTACT_RULES,
): ContactProfiles => ({ current: async () => rules });

/**
 * A made-up chart, FOR TESTS: receivables under "4111", payables under
 * "4011", and the accounts it is told about.
 */
export const createTestContactChart = (
  options: {
    prefixes?: Partial<Record<AccountRole, string | null>>;
    accounts?: Record<string, CollectiveCandidate>;
  } = {},
): ContactChart & {
  set(prefixes: Partial<Record<AccountRole, string | null>>): void;
} => {
  let prefixes: Partial<Record<AccountRole, string | null>> = {
    customer: '4111',
    supplier: '4011',
    ...options.prefixes,
  };
  return {
    defaultPrefix: async (role) => prefixes[role] ?? null,
    candidate: async (accountId) =>
      options.accounts?.[accountId] ?? {
        exists: false,
        postable: false,
        sameTypeAsRole: false,
        branchOwned: false,
      },
    set: (next) => {
      prefixes = { ...prefixes, ...next };
    },
  };
};

/** What other modules hold against contacts, as the test says, FOR TESTS. */
export const createTestContactUsage = (): ContactUsage & {
  set(contactId: string, rolesInUse: ContactRole[]): void;
} => {
  const uses = new Map<string, ContactRole[]>();
  return {
    of: async (contactId) => ({ rolesInUse: uses.get(contactId) ?? [] }),
    set: (contactId, rolesInUse) => {
      uses.set(contactId, rolesInUse);
    },
  };
};

export const createFakeContactsGate = (
  options: { inSetup?: boolean } = {},
): BusinessGate => ({
  enter: async (actor: Actor) => {
    if (options.inSetup && !actor.isOwner) {
      throw new DomainError(
        'TEST_BUSINESS_IN_SETUP',
        'This business is still being set up.',
        {
          kind: 'forbidden',
        },
      );
    }
  },
});

export const createRecordingContactsAudit = (): ContactsAudit & {
  events: (ContactsAuditEvent & { scope: BusinessScope })[];
} => {
  const events: (ContactsAuditEvent & { scope: BusinessScope })[] = [];
  return {
    events,
    record: async (scope, event) => {
      events.push({ ...event, scope });
    },
  };
};

/**
 * A stand-in for the books, FOR TESTS: records each opening balance asked
 * for and numbers it. `refuseWith` makes the next call throw that error.
 */
export const createFakeContactLedger = (): ContactLedger & {
  requests: Parameters<ContactLedger['postOpeningBalance']>[0][];
  refuseWith(error: Error | null): void;
} => {
  const requests: Parameters<ContactLedger['postOpeningBalance']>[0][] = [];
  const posted = new Map<string, string>();
  let refusal: Error | null = null;
  return {
    requests,
    refuseWith: (error) => {
      refusal = error;
    },
    postOpeningBalance: async (request) => {
      requests.push(request);
      if (refusal) throw refusal;
      const key = `${request.contactId}:${request.kind}`;
      const existing = posted.get(key);
      if (existing) {
        return { journalId: key, journalNumber: existing, replayed: true };
      }
      const journalNumber = `OPENING-${String(posted.size + 1).padStart(6, '0')}`;
      posted.set(key, journalNumber);
      return { journalId: key, journalNumber, replayed: false };
    },
  };
};
