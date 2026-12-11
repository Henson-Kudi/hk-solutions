import type { BackupCodeMaker } from '@hk/core/identity/application';
import {
  BACKUP_CODE_ALPHABET,
  BACKUP_CODE_RULES,
} from '@hk/core/identity/domain';
import { randomInt } from 'node:crypto';

/**
 * Backup codes from the system's secure random source: ten characters of
 * thirty-one, about 49 bits each (ADR 0087). Enough, since each is kept as
 * a keyed hash and wrong guesses count against the step-up lockout.
 */
export const secureBackupCodeMaker: BackupCodeMaker = () =>
  Array.from(
    { length: BACKUP_CODE_RULES.length },
    () => BACKUP_CODE_ALPHABET[randomInt(BACKUP_CODE_ALPHABET.length)],
  ).join('');
