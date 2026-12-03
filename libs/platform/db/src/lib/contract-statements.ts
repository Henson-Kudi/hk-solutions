/**
 * Finding what a migration takes away (ADR 0061, CLAUDE.md).
 *
 * A release only adds to a schema. Dropping or renaming something is done
 * in a later release, once no running code uses it, and such a migration
 * needs the contract-migration label and Henson's approval. This finds the
 * lines a reviewer must then look at; CI calls it for every new migration.
 *
 * It errs on the side of asking: `ALTER COLUMN … DROP NOT NULL` loses no
 * data and is still reported, because the word is there. Comments and text
 * in quotes are not looked at.
 */
export interface ContractStatement {
  /** The line of the file, from 1. */
  line: number;
  /** That line as written, trimmed. */
  text: string;
}

/** Keeps the line breaks of what it blanks out, so line numbers stay true. */
const blank = (match: string): string => match.replace(/[^\n]/g, ' ');

const CONTRACT_WORD = /\b(drop|rename)\b/i;

export const findContractStatements = (sql: string): ContractStatement[] => {
  const lines = sql.split('\n');
  const searched = lines
    .join('\n')
    // One pass, so whichever starts first wins: a quote may hold "--", and a
    // comment may hold a quote. A doubled quote inside quoted text ('it''s')
    // reads as two quoted texts side by side, which blanks the same.
    .replace(/'[^']*'|--[^\n]*|\/\*[\s\S]*?\*\//g, blank)
    .split('\n');
  const found: ContractStatement[] = [];
  searched.forEach((line, index) => {
    if (CONTRACT_WORD.test(line)) {
      found.push({ line: index + 1, text: (lines[index] ?? '').trim() });
    }
  });
  return found;
};
