import type {
  ContactMatchQuery,
  ContactQuery,
  ContactRepository,
  ContactsUnitOfWork,
} from '@hk/core/contacts/application';
import {
  CONTACT_ERRORS,
  CONTACT_FIELDS,
  nameKeyOf,
  type AccountRole,
  type AuxiliaryAccount,
  type Contact,
  type ContactField,
  type ContactFields,
} from '@hk/core/contacts/domain';
import {
  ScopedRepository,
  requireTenantContext,
  runWithTenantContext,
  withTenantTransaction,
  type Database,
  type Row,
  type TenantTable,
} from '@hk/platform/db';
import { DomainError, isDomainError } from '@hk/platform/universal';
import {
  and,
  arrayContains,
  asc,
  eq,
  inArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { ContactsTables } from './schema';

/**
 * Contacts on PostgreSQL.
 *
 * Everything goes through ScopedRepository, inside a tenant transaction:
 * every query is filtered by the business in the tenant context, and
 * row-level security refuses anything else.
 *
 * A contact is one row in `contacts` and one row per auxiliary account in
 * `contact_accounts`, written together.
 */

const conflict = (code: string, message: string): DomainError =>
  new DomainError(code, message, { kind: 'conflict' });

const stale = (): DomainError =>
  conflict(
    CONTACT_ERRORS.CHANGED_MEANWHILE,
    'It was changed by someone else. Read it again and retry.',
  );

const REFUSALS: Readonly<Record<string, () => DomainError>> = {
  contacts_pkey: () =>
    conflict(CONTACT_ERRORS.ID_TAKEN, 'Another contact has this id.'),
  contacts_business_id_uq: () =>
    conflict(CONTACT_ERRORS.ID_TAKEN, 'Another contact has this id.'),
  contact_accounts_number_uq: () =>
    new DomainError('CONTACTS_NUMBER_TAKEN', 'The account number is taken.', {
      kind: 'invariant',
    }),
};

const refusedBy = (error: unknown): string | null => {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const { code, constraint, cause } = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (code === '23505' && typeof constraint === 'string') return constraint;
    current = cause;
  }
  return null;
};

const writing = async <T>(action: () => Promise<T>): Promise<T> => {
  try {
    return await action();
  } catch (error) {
    if (
      isDomainError(error) &&
      (error.code === 'ROW_STALE_VERSION' || error.code === 'ROW_NOT_FOUND')
    ) {
      throw stale();
    }
    const refusal = REFUSALS[refusedBy(error) ?? ''];
    if (refusal) throw refusal();
    throw error;
  }
};

class Rows<Table extends TenantTable> extends ScopedRepository<Table> {
  constructor(table: Table) {
    super(table);
  }
  get tx() {
    return this.transaction;
  }
  get it(): Table {
    return this.table;
  }
  where(condition?: SQL): SQL {
    return this.scope(condition);
  }
  all(condition?: SQL): Promise<Row<Table>[]> {
    return this.find(condition);
  }
  byId(id: string) {
    return this.findById(id);
  }
  change(
    id: string,
    version: number,
    patch: Parameters<ScopedRepository<Table>['update']>[2],
  ) {
    return this.update(id, version, patch);
  }
  stamp() {
    const context = requireTenantContext();
    return {
      tenantId: context.tenantId,
      businessId: context.businessId,
      createdBy: context.userId ?? null,
    };
  }
}

type ContactRow = Row<ContactsTables['contacts']>;

const columnsOf = (contact: Contact) => ({
  kind: contact.kind,
  name: contact.name,
  nameKey: nameKeyOf(contact.name),
  roles: [...contact.roles],
  phones: contact.phones,
  phoneNumbers: contact.phones.map((phone) => phone.number),
  emails: [...contact.emails],
  country: contact.country,
  address: contact.address?.line1 ?? null,
  addressLine2: contact.address?.line2 ?? null,
  area: contact.address?.area ?? null,
  city: contact.address?.city ?? null,
  region: contact.address?.region ?? null,
  postalCode: contact.address?.postalCode ?? null,
  poBox: contact.address?.poBox ?? null,
  attention: contact.attention,
  taxIds: contact.taxIds,
  taxIdKeys: contact.taxIds.map((taxId) => `${taxId.key}:${taxId.value}`),
  notes: contact.notes,
  kyc: contact.kyc,
  status: contact.status,
  fieldTimes: contact.fieldTimes,
});

const ROLE_ORDER: readonly AccountRole[] = ['customer', 'supplier'];

type Address = NonNullable<ContactFields['address']>;

/**
 * The address from its columns; null when none is filled. Its parts are in
 * the order the domain keeps them (ADDRESS_PARTS), so that a contact read
 * back is the one written, key for key.
 */
const addressOf = (row: ContactRow): Address | null => {
  const columns: Record<keyof Address, string | null> = {
    line1: row.address,
    line2: row.addressLine2,
    area: row.area,
    city: row.city,
    region: row.region,
    postalCode: row.postalCode,
    poBox: row.poBox,
  };
  const address: Address = {};
  for (const [part, value] of Object.entries(columns)) {
    if (value !== null) address[part as keyof Address] = value;
  }
  return Object.keys(address).length === 0 ? null : address;
};

/**
 * When each field was last changed. A contact saved before its address had
 * parts (migration 0013) kept the times of `address` and `city` apart, and
 * none for its country and attention line: the address takes the later of
 * the two, and the new fields the time the contact was made, the earliest
 * time it holds.
 */
const fieldTimesOf = (
  stored: Record<string, string>,
): Record<ContactField, string> => {
  const made = Object.values(stored).sort()[0] ?? '';
  const later = (a?: string, b?: string): string | undefined =>
    a === undefined ? b : b === undefined || a >= b ? a : b;
  return Object.fromEntries(
    CONTACT_FIELDS.map((field) => [
      field,
      (field === 'address'
        ? later(stored['address'], stored['city'])
        : stored[field]) ?? made,
    ]),
  ) as Record<ContactField, string>;
};

/**
 * PostgreSQL's jsonb keeps an object's keys in its own order. A contact is
 * read back with its keys in the order it was written, so two readings of
 * one contact are the same, key for key.
 */
const kycOf = (kyc: ContactFields['kyc']): ContactFields['kyc'] =>
  kyc === null || kyc === undefined
    ? null
    : {
        documentType: kyc.documentType,
        documentNumber: kyc.documentNumber,
        issuedOn: kyc.issuedOn,
        expiresOn: kyc.expiresOn,
        documentFileIds: kyc.documentFileIds,
        photoFileId: kyc.photoFileId,
      };

export class PgContactRepository implements ContactRepository {
  private readonly contacts: Rows<ContactsTables['contacts']>;
  private readonly accounts: Rows<ContactsTables['contactAccounts']>;
  private readonly sequences: Rows<ContactsTables['contactAccountSequences']>;
  private readonly prefixes: Rows<ContactsTables['contactAccountPrefixes']>;

  /** `newId` makes row ids: a UUID v7 generator in production. */
  constructor(
    tables: ContactsTables,
    private readonly newId: () => string,
  ) {
    this.contacts = new Rows(tables.contacts);
    this.accounts = new Rows(tables.contactAccounts);
    this.sequences = new Rows(tables.contactAccountSequences);
    this.prefixes = new Rows(tables.contactAccountPrefixes);
  }

  /** Contacts from their rows, with their accounts. */
  private async withAccounts(rows: ContactRow[]): Promise<Contact[]> {
    if (rows.length === 0) return [];
    const accountRows = await this.accounts.all(
      inArray(
        this.accounts.it.contactId,
        rows.map((row) => row.id),
      ),
    );
    return rows.map((row): Contact => {
      const fields: ContactFields = {
        kind: row.kind as ContactFields['kind'],
        name: row.name,
        roles: row.roles as ContactFields['roles'],
        country: row.country,
        phones: (row.phones as ContactFields['phones']).map((phone) => ({
          number: phone.number,
          label: phone.label,
          whatsapp: phone.whatsapp,
        })),
        emails: row.emails,
        address: addressOf(row),
        attention: row.attention,
        taxIds: (row.taxIds as ContactFields['taxIds']).map((taxId) => ({
          key: taxId.key,
          value: taxId.value,
        })),
        notes: row.notes,
        kyc: kycOf(row.kyc as ContactFields['kyc']),
      };
      const accounts: AuxiliaryAccount[] = accountRows
        .filter((account) => account.contactId === row.id)
        .map((account) => ({
          role: account.role as AccountRole,
          number: account.number,
          collectiveAccountId: account.collectiveAccountId,
        }))
        .sort(
          (a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role),
        );
      return {
        id: row.id,
        ...fields,
        status: row.status as Contact['status'],
        accounts,
        fieldTimes: fieldTimesOf(row.fieldTimes as Record<string, string>),
        version: row.version,
      };
    });
  }

  private async sorted(condition?: SQL, limit?: number): Promise<ContactRow[]> {
    const table = this.contacts.it;
    const query = this.contacts.tx
      .select()
      .from(table)
      .where(this.contacts.where(condition))
      .orderBy(asc(table.nameKey), asc(table.id));
    return (await (limit === undefined
      ? query
      : query.limit(limit))) as ContactRow[];
  }

  async findById(contactId: string): Promise<Contact | null> {
    const row = await this.contacts.byId(contactId);
    return row ? ((await this.withAccounts([row]))[0] ?? null) : null;
  }

  async list(query: ContactQuery): Promise<Contact[]> {
    const table = this.contacts.it;
    const after = query.after ?? null;
    const rows = await this.sorted(
      and(
        query.status === undefined ? undefined : eq(table.status, query.status),
        query.role === undefined
          ? undefined
          : arrayContains(table.roles, [query.role]),
        query.search === undefined
          ? undefined
          : sql`${table.nameKey} like ${`%${query.search}%`}`,
        after === null
          ? undefined
          : sql`(${table.nameKey}, ${table.id}) > (${after.nameKey}, ${after.id}::uuid)`,
      ),
      query.limit,
    );
    return this.withAccounts(rows);
  }

  async findMatches(query: ContactMatchQuery): Promise<Contact[]> {
    const table = this.contacts.it;
    const clauses: SQL[] = [];
    if (query.phoneNumbers.length > 0) {
      clauses.push(
        sql`${table.phoneNumbers} && ${sql.param([...query.phoneNumbers])}::text[]`,
      );
    }
    if (query.emails.length > 0) {
      clauses.push(
        sql`${table.emails} && ${sql.param([...query.emails])}::text[]`,
      );
    }
    if (query.taxIds.length > 0) {
      clauses.push(
        sql`${table.taxIdKeys} && ${sql.param([...query.taxIds])}::text[]`,
      );
    }
    if (query.nameKey !== '') clauses.push(eq(table.nameKey, query.nameKey));
    if (clauses.length === 0) return [];
    return this.withAccounts(await this.sorted(or(...clauses)));
  }

  private async writeAccounts(contact: Contact): Promise<void> {
    const table = this.accounts.it;
    for (const account of contact.accounts) {
      await this.accounts.tx
        .insert(table)
        .values({
          ...this.accounts.stamp(),
          id: this.newId(),
          contactId: contact.id,
          role: account.role,
          number: account.number,
          collectiveAccountId: account.collectiveAccountId,
        })
        .onConflictDoUpdate({
          target: [table.businessId, table.contactId, table.role],
          set: {
            number: account.number,
            collectiveAccountId: account.collectiveAccountId,
            updatedAt: sql`now()`,
            version: sql`${table.version} + 1`,
          },
        });
    }
  }

  insert(contact: Contact): Promise<void> {
    return writing(async () => {
      await this.contacts.tx.insert(this.contacts.it).values({
        ...this.contacts.stamp(),
        id: contact.id,
        ...columnsOf(contact),
      });
      await this.writeAccounts(contact);
    });
  }

  async update(contact: Contact): Promise<Contact> {
    return writing(async () => {
      await this.contacts.change(
        contact.id,
        contact.version,
        columnsOf(contact),
      );
      // An account is never removed: its number stays the contact's.
      await this.writeAccounts(contact);
      const saved = await this.findById(contact.id);
      if (!saved) throw stale();
      return saved;
    });
  }

  async nextAccountSequence(role: AccountRole): Promise<number> {
    const table = this.sequences.it;
    const [row] = await this.sequences.tx
      .insert(table)
      .values({
        ...this.sequences.stamp(),
        id: this.newId(),
        role,
        lastNumber: 1,
      })
      .onConflictDoUpdate({
        target: [table.businessId, table.role],
        set: {
          lastNumber: sql`${table.lastNumber} + 1`,
          updatedAt: sql`now()`,
        },
      })
      .returning({ lastNumber: table.lastNumber });
    return row?.lastNumber ?? 1;
  }

  async getAccountPrefix(role: AccountRole): Promise<string | null> {
    const [row] = await this.prefixes.all(eq(this.prefixes.it.role, role));
    return row?.prefix ?? null;
  }

  async setAccountPrefix(
    role: AccountRole,
    prefix: string | null,
  ): Promise<void> {
    const table = this.prefixes.it;
    if (prefix === null) {
      await this.prefixes.tx
        .delete(table)
        .where(this.prefixes.where(eq(table.role, role)));
      return;
    }
    await this.prefixes.tx
      .insert(table)
      .values({ ...this.prefixes.stamp(), id: this.newId(), role, prefix })
      .onConflictDoUpdate({
        target: [table.businessId, table.role],
        set: {
          prefix,
          updatedAt: sql`now()`,
          version: sql`${table.version} + 1`,
        },
      });
  }
}

export const createPgContactsUnitOfWork = (
  database: Database,
): ContactsUnitOfWork => ({
  tenant: (scope, action) =>
    runWithTenantContext(
      { tenantId: scope.tenantId, businessId: scope.businessId },
      () => withTenantTransaction(database, action),
    ),
});
