/** What a contact is to the business: any of these, together. */
export const CONTACT_ROLES = ['customer', 'supplier', 'employee'] as const;
export type ContactRole = (typeof CONTACT_ROLES)[number];
