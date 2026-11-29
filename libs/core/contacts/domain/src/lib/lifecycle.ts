import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import type { Contact } from './contact';
import type { ContactRole } from './roles';
import { CONTACT_ERRORS } from './errors';

/**
 * Roles that cannot go, and contacts that cannot be archived.
 *
 * Contacts know nothing of invoices, bills, debts or employment: those are
 * other modules'. What depends on a contact is passed in as plain facts,
 * from them.
 */

/** What other modules hold against a contact. */
export interface ContactUse {
  /** The roles something still depends on: an open debt, an employment. */
  rolesInUse: readonly ContactRole[];
}

/** An edit's new roles may drop only roles nothing depends on. */
export const judgeRoleChange = (
  contact: Contact,
  roles: readonly ContactRole[],
  use: ContactUse,
): Result<null> => {
  const dropped = contact.roles.filter((role) => !roles.includes(role));
  const inUse = dropped.filter((role) => use.rolesInUse.includes(role));
  if (inUse.length > 0) {
    return err(
      new DomainError(
        CONTACT_ERRORS.ROLE_IN_USE,
        'This role cannot be removed while something still depends on it.',
        { details: { role: inUse[0] ?? null } },
      ),
    );
  }
  return ok(null);
};

/** A contact is archived only when nothing depends on any of its roles. */
export const planArchive = (
  contact: Contact,
  use: ContactUse,
): Result<Contact> => {
  if (contact.status === 'ARCHIVED') return ok(contact);
  if (use.rolesInUse.length > 0) {
    return err(
      new DomainError(
        CONTACT_ERRORS.CONTACT_IN_USE,
        'This contact cannot be archived while something still depends on it.',
        { details: { role: use.rolesInUse[0] ?? null } },
      ),
    );
  }
  return ok({ ...contact, status: 'ARCHIVED' });
};

export const planRestore = (contact: Contact): Contact =>
  contact.status === 'ACTIVE' ? contact : { ...contact, status: 'ACTIVE' };
