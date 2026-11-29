import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { CATALOG_ERRORS } from './errors';

/** Statuses every catalog record shares: archived ones are hidden from pickers. */
export const CATALOG_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type CatalogStatus = (typeof CATALOG_STATUSES)[number];

/**
 * The key two names are compared by: accents, case, spaces and punctuation
 * do not make a name different. "Pièce" and "piece" are the same name.
 */
export const nameKeyOf = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export const fieldInvalid = (field: string, reason: string): DomainError =>
  new DomainError(CATALOG_ERRORS.FIELD_INVALID, 'A field is not valid.', {
    kind: 'validation',
    details: { field, reason },
  });

/** Text a person typed: trimmed, with inner runs of spaces made one. */
export const parseName = (
  field: string,
  value: unknown,
  maxLength: number,
): Result<string> => {
  if (typeof value !== 'string') return err(fieldInvalid(field, 'required'));
  const text = value.trim().replace(/\s+/g, ' ');
  if (nameKeyOf(text) === '') return err(fieldInvalid(field, 'required'));
  if (text.length > maxLength) return err(fieldInvalid(field, 'too_long'));
  return ok(text);
};

/** Optional text: null when absent or blank. */
export const parseOptionalText = (
  field: string,
  value: unknown,
  maxLength: number,
): Result<string | null> => {
  if (value === undefined || value === null) return ok(null);
  if (typeof value !== 'string') return err(fieldInvalid(field, 'invalid'));
  const text = value.trim();
  if (text === '') return ok(null);
  if (text.length > maxLength) return err(fieldInvalid(field, 'too_long'));
  return ok(text);
};

/**
 * Whether a name is free among its siblings: none of them, archived ones
 * included, has it when compared without case, accents or punctuation.
 * `selfId` is the record being renamed, or null for a new one.
 */
export const judgeNameFree = (
  name: string,
  siblings: readonly { id: string; name: string }[],
  selfId: string | null,
  taken: { code: string; message: string },
): Result<true> => {
  const key = nameKeyOf(name);
  return siblings.some(
    (sibling) => sibling.id !== selfId && nameKeyOf(sibling.name) === key,
  )
    ? err(new DomainError(taken.code, taken.message, { kind: 'conflict' }))
    : ok(true);
};

/** A record is changed only while active. */
export const judgeEditable = (
  status: CatalogStatus,
  archived: { code: string; message: string },
): Result<true> =>
  status === 'ARCHIVED'
    ? err(
        new DomainError(archived.code, archived.message, { kind: 'conflict' }),
      )
    : ok(true);
