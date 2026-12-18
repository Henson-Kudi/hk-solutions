import {
  CONTACT_ERRORS,
  accountsAwaitingNumbers,
  applyContactPatch,
  checkAddressInCountry,
  findPossibleDuplicates,
  formatAuxiliaryNumber,
  judgeRoleChange,
  nameKeyOf,
  newContact,
  numberAccount,
  parseAuxiliaryPrefix,
  parseContactFields,
  parseContactPatch,
  planArchive,
  planCollectiveAccount,
  planRestore,
  type AccountRole,
  type Contact,
  type ContactField,
  type ContactFields,
  type ContactRole,
  type ContactStatus,
  type PossibleDuplicate,
} from '@hk/core/contacts/domain';
import {
  DomainError,
  type DomainErrorKind,
  type Result,
} from '@hk/platform/universal';
import type {
  Actor,
  BusinessGate,
  BusinessScope,
  ContactChart,
  ContactProfiles,
  ContactRepository,
  ContactLedger,
  ContactUsage,
  ContactsAudit,
  ContactsUnitOfWork,
  OpeningSide,
} from './ports';

/**
 * Contacts: creating, editing, finding, archiving, and the numbering of
 * their auxiliary accounts.
 *
 * Creating and editing a contact work offline (plan 6.1): a cashier adds a
 * walk-in customer with no connection. The device runs the same use case
 * against its own storage, and the server runs it again when the command
 * arrives. Each field keeps the edit made last on its device's clock.
 *
 * What works only online: archiving and restoring (they ask other modules
 * what depends on a contact), and anything about accounts and their
 * numbering (they need the chart and the business's one sequence).
 */
export const CONTACT_USE_CASES = {
  createContact: { name: 'core.contacts.create_contact', offline: true },
  updateContact: { name: 'core.contacts.update_contact', offline: true },
  getContact: { name: 'core.contacts.get_contact', offline: true },
  listContacts: { name: 'core.contacts.list_contacts', offline: true },
  findPossibleDuplicates: {
    name: 'core.contacts.find_possible_duplicates',
    offline: true,
  },
  archiveContact: { name: 'core.contacts.archive_contact', offline: false },
  restoreContact: { name: 'core.contacts.restore_contact', offline: false },
  setCollectiveAccount: {
    name: 'core.contacts.set_collective_account',
    offline: false,
  },
  getAccountNumbering: {
    name: 'core.contacts.get_account_numbering',
    offline: false,
  },
  setAccountPrefix: {
    name: 'core.contacts.set_account_prefix',
    offline: false,
  },
  // It posts to the books, which the server keeps.
  recordOpeningBalance: {
    name: 'core.contacts.record_opening_balance',
    offline: false,
  },
} as const;

/** The permissions of contacts (@hk/contracts/permissions). The owner needs none. */
export const CONTACT_PERMISSIONS = {
  view: 'contacts:view',
  create: 'contacts:create',
  update: 'contacts:update',
  archive: 'contacts:archive',
  kyc: 'contacts:kyc',
  configure: 'contacts:configure',
  openingBalance: 'contacts:opening_balance',
} as const;

type ContactPermission =
  (typeof CONTACT_PERMISSIONS)[keyof typeof CONTACT_PERMISSIONS];

export interface ContactsOptions {
  contacts: ContactRepository;
  profiles: ContactProfiles;
  chart: ContactChart;
  usage: ContactUsage;
  gate: BusinessGate;
  unitOfWork: ContactsUnitOfWork;
  /**
   * "assign" on the server: new auxiliary accounts get their numbers at
   * once. "defer" on a device: they wait for the server, which keeps the
   * business's one sequence.
   */
  numbering?: 'assign' | 'defer';
  audit?: ContactsAudit;
  /** The books, for opening balances. Without it they are refused. */
  ledger?: ContactLedger;
}

interface InBusiness {
  scope: BusinessScope;
  actor: Actor;
}

/**
 * A contact as a person sees it. Without `contacts:kyc`, the identity
 * document is left out, and `kycHidden` says so.
 */
export interface ContactView extends Contact {
  kycHidden: boolean;
}

export interface AccountNumbering {
  role: AccountRole;
  /** The merchant's prefix, or null when the default applies. */
  prefix: string | null;
  /** The prefix the next account gets: the merchant's, or the collective account's code. */
  effectivePrefix: string | null;
}

export interface ContactsService {
  /**
   * Creates a contact. `contactId` is made by the caller (a UUID v7 on the
   * device), so a command sent twice creates one contact. `occurredAt` is
   * when it was made, on the device's clock.
   */
  createContact(
    input: InBusiness & {
      contactId: string;
      fields: unknown;
      occurredAt: string;
    },
  ): Promise<ContactView>;
  /**
   * Changes the fields named in `changes`. Each takes the edit unless a
   * later edit, by `occurredAt`, already changed it.
   */
  updateContact(
    input: InBusiness & {
      contactId: string;
      changes: unknown;
      occurredAt: string;
    },
  ): Promise<{
    contact: ContactView;
    changed: ContactField[];
    overruled: ContactField[];
  }>;
  getContact(input: InBusiness & { contactId: string }): Promise<ContactView>;
  /** Active contacts unless asked otherwise, by name, a page at a time. */
  listContacts(
    input: InBusiness & {
      status?: ContactStatus;
      role?: ContactRole;
      search?: string;
      after?: { nameKey: string; id: string } | null;
      limit?: number;
    },
  ): Promise<ContactView[]>;
  /**
   * The contacts the one being entered may be: for the "is this the same
   * person?" question. Never a refusal.
   */
  findPossibleDuplicates(
    input: InBusiness & { fields: unknown; exceptId?: string },
  ): Promise<PossibleDuplicate[]>;
  archiveContact(
    input: InBusiness & { contactId: string },
  ): Promise<ContactView>;
  restoreContact(
    input: InBusiness & { contactId: string },
  ): Promise<ContactView>;
  /** Puts one of a contact's accounts under another collective account, or back with null. */
  setCollectiveAccount(
    input: InBusiness & {
      contactId: string;
      role: AccountRole;
      collectiveAccountId: string | null;
    },
  ): Promise<ContactView>;
  getAccountNumbering(input: InBusiness): Promise<AccountNumbering[]>;
  /** The prefix of the role's next account numbers, or null for the default. Existing numbers stay. */
  setAccountPrefix(
    input: InBusiness & { role: AccountRole; prefix: unknown },
  ): Promise<AccountNumbering>;
  /**
   * Records what a customer owed the business, or the business a
   * supplier, before it used HK: an OPENING journal against the equity
   * account the business chose (capital, retained earnings). Once per
   * contact and role.
   */
  recordOpeningBalance(
    input: InBusiness & {
      contactId: string;
      role: AccountRole;
      amount: string;
      side: OpeningSide;
      offsetAccountId: string;
      branchId: string;
      /** The day it is recorded at; today when left out. */
      asOf?: string;
    },
  ): Promise<{ journalNumber: string; replayed: boolean }>;
}

const failure = (
  code: string,
  message: string,
  kind: DomainErrorKind,
  details?: Record<string, string | number | boolean | null>,
): DomainError => new DomainError(code, message, { kind, details });

const denied = (): DomainError =>
  failure(
    CONTACT_ERRORS.ACCESS_DENIED,
    'You do not have access to do this.',
    'forbidden',
  );

const notFound = (): DomainError =>
  failure(
    CONTACT_ERRORS.CONTACT_NOT_FOUND,
    'The contact was not found.',
    'not-found',
  );

const valueOf = <T>(result: Result<T>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** A device's clock time, in UTC: what last-writer-wins compares. */
const timeOf = (value: unknown): string => {
  if (typeof value !== 'string' || !TIME.test(value)) {
    throw failure(
      CONTACT_ERRORS.FIELD_INVALID,
      'A field is not valid.',
      'validation',
      { field: 'occurredAt', reason: 'time_invalid' },
    );
  }
  // One form, so times compare as text: milliseconds always written.
  return new Date(value).toISOString();
};

const LIST_LIMIT = { default: 50, max: 200 } as const;

export const createContacts = (options: ContactsOptions): ContactsService => {
  const { contacts, profiles, chart, usage, gate, unitOfWork, audit, ledger } =
    options;
  const numbering = options.numbering ?? 'assign';

  const may = (actor: Actor, needed: ContactPermission): boolean =>
    actor.isOwner || actor.permissions.includes(needed);

  const within = <T>(
    input: InBusiness,
    needed: ContactPermission,
    action: () => Promise<T>,
  ): Promise<T> =>
    unitOfWork.tenant(input.scope, async () => {
      await gate.enter(input.actor);
      if (!may(input.actor, needed)) throw denied();
      return action();
    });

  const view = (actor: Actor, contact: Contact): ContactView =>
    may(actor, CONTACT_PERMISSIONS.kyc)
      ? { ...contact, kycHidden: false }
      : { ...contact, kyc: null, kycHidden: true };

  const found = async (contactId: string): Promise<Contact> => {
    const contact = await contacts.findById(contactId);
    if (!contact) throw notFound();
    return contact;
  };

  const effectivePrefix = async (role: AccountRole): Promise<string | null> =>
    (await contacts.getAccountPrefix(role)) ??
    (await chart.defaultPrefix(role));

  /** Gives every account still waiting its number, on the server. */
  const assignNumbers = async (contact: Contact): Promise<Contact> => {
    if (numbering === 'defer') return contact;
    let next = contact;
    for (const role of accountsAwaitingNumbers(contact)) {
      const prefix = await effectivePrefix(role);
      // With no collective account in the chart, there is nothing to
      // number it after: it waits, like an offline one.
      if (prefix === null) continue;
      next = numberAccount(
        next,
        role,
        formatAuxiliaryNumber(prefix, await contacts.nextAccountSequence(role)),
      );
    }
    return next;
  };

  const record = async (
    input: InBusiness,
    action: 'create' | 'update',
    entity: { type: string; id: string },
    details: Record<string, string | number | boolean | null | string[]>,
  ): Promise<void> => {
    await audit?.record(input.scope, {
      actorUserId: input.actor.userId,
      action,
      entityType: entity.type,
      entityId: entity.id,
      details,
    });
  };

  const numbersOf = (contact: Contact): string[] =>
    contact.accounts.flatMap((account) =>
      account.number === null ? [] : [`${account.role}:${account.number}`],
    );

  const createContact: ContactsService['createContact'] = (input) =>
    within(input, CONTACT_PERMISSIONS.create, async () => {
      const occurredAt = timeOf(input.occurredAt);
      const fields = valueOf(
        parseContactFields(input.fields, await profiles.current()),
      );
      if (fields.kyc !== null && !may(input.actor, CONTACT_PERMISSIONS.kyc)) {
        throw denied();
      }
      if (typeof input.contactId !== 'string' || input.contactId === '') {
        throw failure(
          CONTACT_ERRORS.FIELD_INVALID,
          'A field is not valid.',
          'validation',
          { field: 'contactId', reason: 'required' },
        );
      }
      const existing = await contacts.findById(input.contactId);
      if (existing) {
        // The same command again: the contact it made.
        const same = (Object.keys(fields) as (keyof ContactFields)[]).every(
          (field) =>
            JSON.stringify(existing[field]) === JSON.stringify(fields[field]),
        );
        if (same) return view(input.actor, existing);
        throw failure(
          CONTACT_ERRORS.ID_TAKEN,
          'Another contact has this id.',
          'conflict',
        );
      }
      const contact = await assignNumbers(
        newContact(input.contactId, fields, occurredAt),
      );
      await contacts.insert(contact);
      await record(
        input,
        'create',
        { type: 'core.contact', id: contact.id },
        {
          kind: contact.kind,
          roles: [...contact.roles],
          accounts: numbersOf(contact),
          occurredAt,
        },
      );
      return view(input.actor, contact);
    });

  const updateContact: ContactsService['updateContact'] = (input) =>
    within(input, CONTACT_PERMISSIONS.update, async () => {
      const occurredAt = timeOf(input.occurredAt);
      // The contact first: its country decides how the address and the
      // phone numbers of the edit are read.
      const current = await found(input.contactId);
      const rules = await profiles.current();
      const patch = valueOf(
        parseContactPatch(input.changes, rules, current, occurredAt),
      );
      if ('kyc' in patch && !may(input.actor, CONTACT_PERMISSIONS.kyc)) {
        throw denied();
      }
      if (current.status === 'ARCHIVED') {
        throw failure(
          CONTACT_ERRORS.ARCHIVED,
          'An archived contact is not edited. Restore it first.',
          'conflict',
        );
      }
      const edit = valueOf(
        checkAddressInCountry(
          applyContactPatch(current, patch, occurredAt),
          rules,
          occurredAt,
        ),
      );
      if (edit.changed.includes('roles')) {
        valueOf(
          judgeRoleChange(
            current,
            edit.contact.roles,
            await usage.of(current.id),
          ),
        );
      }
      if (edit.changed.length === 0) {
        return {
          contact: view(input.actor, current),
          changed: [],
          overruled: edit.overruled,
        };
      }
      const saved = await contacts.update(await assignNumbers(edit.contact));
      await record(
        input,
        'update',
        { type: 'core.contact', id: saved.id },
        {
          changed: edit.changed,
          // Which fields a later edit from another device had already
          // changed: both edits are on the record, neither's values.
          overruled: edit.overruled,
          accounts: numbersOf(saved),
          occurredAt,
        },
      );
      return {
        contact: view(input.actor, saved),
        changed: edit.changed,
        overruled: edit.overruled,
      };
    });

  const setStatus = (
    input: InBusiness & { contactId: string },
    to: 'ARCHIVED' | 'ACTIVE',
  ): Promise<ContactView> =>
    within(input, CONTACT_PERMISSIONS.archive, async () => {
      const current = await found(input.contactId);
      const next =
        to === 'ARCHIVED'
          ? valueOf(planArchive(current, await usage.of(current.id)))
          : planRestore(current);
      if (next === current) return view(input.actor, current);
      const saved = await contacts.update(next);
      await record(
        input,
        'update',
        { type: 'core.contact', id: saved.id },
        { changed: ['status'], status: to },
      );
      return view(input.actor, saved);
    });

  const numberingOf = async (role: AccountRole): Promise<AccountNumbering> => ({
    role,
    prefix: await contacts.getAccountPrefix(role),
    effectivePrefix: await effectivePrefix(role),
  });

  return {
    createContact,
    updateContact,
    getContact: (input) =>
      within(input, CONTACT_PERMISSIONS.view, async () =>
        view(input.actor, await found(input.contactId)),
      ),
    listContacts: (input) =>
      within(input, CONTACT_PERMISSIONS.view, async () => {
        const limit = Math.min(
          Math.max(Math.trunc(input.limit ?? LIST_LIMIT.default), 1),
          LIST_LIMIT.max,
        );
        const search =
          typeof input.search === 'string' ? nameKeyOf(input.search) : '';
        return (
          await contacts.list({
            status: input.status ?? 'ACTIVE',
            ...(input.role === undefined ? {} : { role: input.role }),
            ...(search === '' ? {} : { search }),
            after: input.after ?? null,
            limit,
          })
        ).map((contact) => view(input.actor, contact));
      }),
    findPossibleDuplicates: (input) =>
      within(input, CONTACT_PERMISSIONS.view, async () => {
        const raw = (input.fields ?? {}) as Record<string, unknown>;
        // A duplicate is looked for while the person is still typing: the
        // fields need not be complete, only readable.
        const fields = valueOf(
          parseContactFields(
            {
              name: raw['name'],
              roles: ['customer'],
              // Phone numbers typed the local way are the contact's country's.
              country: raw['country'],
              phones: raw['phones'],
              emails: raw['emails'],
              taxIds: raw['taxIds'],
            },
            await profiles.current(),
          ),
        );
        const candidates = await contacts.findMatches({
          phoneNumbers: fields.phones.map((phone) => phone.number),
          emails: fields.emails,
          taxIds: fields.taxIds.map((taxId) => `${taxId.key}:${taxId.value}`),
          nameKey: nameKeyOf(fields.name),
        });
        return findPossibleDuplicates(candidates, fields, {
          ...(input.exceptId === undefined ? {} : { exceptId: input.exceptId }),
        });
      }),
    archiveContact: (input) => setStatus(input, 'ARCHIVED'),
    restoreContact: (input) => setStatus(input, 'ACTIVE'),
    setCollectiveAccount: (input) =>
      within(input, CONTACT_PERMISSIONS.configure, async () => {
        const current = await found(input.contactId);
        const next = valueOf(
          planCollectiveAccount(
            current,
            input.role,
            input.collectiveAccountId,
            input.collectiveAccountId === null
              ? null
              : await chart.candidate(input.collectiveAccountId, input.role),
          ),
        );
        if (
          JSON.stringify(next.accounts) === JSON.stringify(current.accounts)
        ) {
          return view(input.actor, current);
        }
        const saved = await contacts.update(next);
        await record(
          input,
          'update',
          { type: 'core.contact', id: saved.id },
          {
            changed: ['accounts'],
            role: input.role,
            collectiveAccountId: input.collectiveAccountId,
          },
        );
        return view(input.actor, saved);
      }),
    getAccountNumbering: (input) =>
      within(input, CONTACT_PERMISSIONS.view, () =>
        Promise.all([numberingOf('customer'), numberingOf('supplier')]),
      ),
    setAccountPrefix: (input) =>
      within(input, CONTACT_PERMISSIONS.configure, async () => {
        const prefix =
          input.prefix === null
            ? null
            : valueOf(parseAuxiliaryPrefix(input.prefix));
        const before = await contacts.getAccountPrefix(input.role);
        if (before !== prefix) {
          await contacts.setAccountPrefix(input.role, prefix);
          await record(
            input,
            'update',
            { type: 'core.contact_numbering', id: input.role },
            { role: input.role, from: before, to: prefix },
          );
        }
        return numberingOf(input.role);
      }),
    recordOpeningBalance: (input) =>
      within(input, CONTACT_PERMISSIONS.openingBalance, async () => {
        if (!ledger) {
          throw failure(
            CONTACT_ERRORS.LEDGER_NOT_CONFIGURED,
            'Opening balances need the business’s books.',
            'invariant',
          );
        }
        const contact = await found(input.contactId);
        if (contact.status === 'ARCHIVED') {
          throw failure(
            CONTACT_ERRORS.ARCHIVED,
            'An archived contact is not edited. Restore it first.',
            'conflict',
          );
        }
        const account = contact.accounts.find(
          (each) => each.role === input.role,
        );
        if (!contact.roles.includes(input.role) || !account) {
          throw failure(
            CONTACT_ERRORS.ROLE_NOT_HELD,
            'The contact does not hold this role.',
            'validation',
            { role: String(input.role) },
          );
        }
        const posted = await ledger.postOpeningBalance({
          contactId: contact.id,
          kind: input.role,
          collectiveAccountId: account.collectiveAccountId,
          amount: input.amount,
          side: input.side,
          offsetAccountId: input.offsetAccountId,
          branchId: input.branchId,
          ...(input.asOf === undefined ? {} : { asOf: input.asOf }),
        });
        if (!posted.replayed) {
          // Which journal, never the amount.
          await record(
            input,
            'create',
            { type: 'core.contact_opening', id: contact.id },
            {
              role: input.role,
              side: input.side,
              journalNumber: posted.journalNumber,
            },
          );
        }
        return {
          journalNumber: posted.journalNumber,
          replayed: posted.replayed,
        };
      }),
  };
};
