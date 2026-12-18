import { tenantColumns, tenantIsolation } from '@hk/platform/db';
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  unique,
  uniqueIndex,
  uuid,
  type PgSchema,
} from 'drizzle-orm/pg-core';

/**
 * The contacts tables.
 *
 *   export const contacts = contactsTables(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * Every table is tenant-scoped: it has the tenant columns and the
 * row-level security policy, and is reached through ScopedRepository.
 *
 * A contact holds personal data: phone numbers, email addresses, an
 * identity document. The columns that are searched (numbers, addresses,
 * registration numbers) are kept beside the full values so they can be
 * indexed.
 */
export const contactsTables = (schema: PgSchema) => {
  const contacts = schema.table(
    'contacts',
    {
      ...tenantColumns,
      /** "person" or "organisation". */
      kind: text('kind').notNull(),
      name: text('name').notNull(),
      /** The name without case, accents or punctuation: for sorting and searching. */
      nameKey: text('name_key').notNull(),
      /** "customer", "supplier", "employee": at least one. */
      roles: text('roles').array().notNull(),
      /** [{ number, label, whatsapp }]. */
      phones: jsonb('phones').notNull(),
      /** The numbers alone, E.164: for finding a contact by phone. */
      phoneNumbers: text('phone_numbers').array().notNull(),
      emails: text('emails').array().notNull(),
      /** ISO 3166-1 alpha-2: the business's, unless the contact is abroad. */
      country: text('country').notNull(),
      /**
       * The address, by part (ADR 0114). `address` is the first street line
       * and `city` the city: the columns the address had before it had parts.
       */
      address: text('address'),
      addressLine2: text('address_line2'),
      area: text('area'),
      city: text('city'),
      region: text('region'),
      postalCode: text('postal_code'),
      poBox: text('po_box'),
      /** The person a document is addressed to. */
      attention: text('attention'),
      /** [{ key, value }]. */
      taxIds: jsonb('tax_ids').notNull(),
      /** "key:VALUE": for finding a contact by registration number. */
      taxIdKeys: text('tax_id_keys').array().notNull(),
      notes: text('notes'),
      /** The identity document, or null. */
      kyc: jsonb('kyc'),
      /** "ACTIVE" or "ARCHIVED". */
      status: text('status').notNull(),
      /** When each field was last changed, on the clock of the device that changed it. */
      fieldTimes: jsonb('field_times').notNull(),
    },
    (table) => [
      unique('contacts_business_id_uq').on(table.businessId, table.id),
      index('contacts_name_idx').on(table.businessId, table.nameKey, table.id),
      index('contacts_phones_idx').using('gin', table.phoneNumbers),
      index('contacts_emails_idx').using('gin', table.emails),
      index('contacts_tax_ids_idx').using('gin', table.taxIdKeys),
      check('contacts_kind', sql`${table.kind} in ('person', 'organisation')`),
      check('contacts_status', sql`${table.status} in ('ACTIVE', 'ARCHIVED')`),
      check('contacts_country', sql`${table.country} ~ '^[A-Z]{2}$'`),
      check(
        'contacts_name',
        sql`char_length(${table.name}) between 1 and 200 and ${table.nameKey} <> ''`,
      ),
      check(
        'contacts_roles',
        sql`cardinality(${table.roles}) between 1 and 3 and ${table.roles} <@ array['customer', 'supplier', 'employee']`,
      ),
      check('contacts_phones', sql`jsonb_typeof(${table.phones}) = 'array'`),
      check('contacts_tax_ids', sql`jsonb_typeof(${table.taxIds}) = 'array'`),
      check(
        'contacts_kyc',
        sql`${table.kyc} is null or jsonb_typeof(${table.kyc}) = 'object'`,
      ),
      check(
        'contacts_field_times',
        sql`jsonb_typeof(${table.fieldTimes}) = 'object'`,
      ),
      ...tenantIsolation('contacts', table),
    ],
  );

  const contactAccounts = schema.table(
    'contact_accounts',
    {
      ...tenantColumns,
      contactId: uuid('contact_id').notNull(),
      /** "customer" or "supplier". */
      role: text('role').notNull(),
      /** "4111-00042"; null until the server gives it. */
      number: text('number'),
      /**
       * The collective account, or null for the one holding the role's
       * posting role. Not a foreign key: the accounts table is defined by
       * core/accounts; the use case checks the account in the chart.
       */
      collectiveAccountId: uuid('collective_account_id'),
    },
    (table) => [
      uniqueIndex('contact_accounts_contact_role_uq').on(
        table.businessId,
        table.contactId,
        table.role,
      ),
      // An auxiliary number is on one account of the business, ever.
      uniqueIndex('contact_accounts_number_uq')
        .on(table.businessId, table.number)
        .where(sql`${table.number} is not null`),
      foreignKey({
        name: 'contact_accounts_contact_fk',
        columns: [table.businessId, table.contactId],
        foreignColumns: [contacts.businessId, contacts.id],
      }),
      check(
        'contact_accounts_role',
        sql`${table.role} in ('customer', 'supplier')`,
      ),
      check(
        'contact_accounts_number',
        sql`${table.number} is null or ${table.number} ~ '^[A-Z0-9]{1,12}-[0-9]{5,}$'`,
      ),
      ...tenantIsolation('contact_accounts', table),
    ],
  );

  const contactAccountSequences = schema.table(
    'contact_account_sequences',
    {
      ...tenantColumns,
      role: text('role').notNull(),
      /** The last sequence number given. */
      lastNumber: integer('last_number').notNull(),
    },
    (table) => [
      uniqueIndex('contact_account_sequences_role_uq').on(
        table.businessId,
        table.role,
      ),
      check(
        'contact_account_sequences_role',
        sql`${table.role} in ('customer', 'supplier')`,
      ),
      check('contact_account_sequences_last', sql`${table.lastNumber} >= 1`),
      ...tenantIsolation('contact_account_sequences', table),
    ],
  );

  const contactAccountPrefixes = schema.table(
    'contact_account_prefixes',
    {
      ...tenantColumns,
      role: text('role').notNull(),
      prefix: text('prefix').notNull(),
    },
    (table) => [
      uniqueIndex('contact_account_prefixes_role_uq').on(
        table.businessId,
        table.role,
      ),
      check(
        'contact_account_prefixes_role',
        sql`${table.role} in ('customer', 'supplier')`,
      ),
      check(
        'contact_account_prefixes_prefix',
        sql`${table.prefix} ~ '^[A-Z0-9]{1,12}$'`,
      ),
      ...tenantIsolation('contact_account_prefixes', table),
    ],
  );

  return {
    contacts,
    contactAccounts,
    contactAccountSequences,
    contactAccountPrefixes,
  };
};

export type ContactsTables = ReturnType<typeof contactsTables>;
