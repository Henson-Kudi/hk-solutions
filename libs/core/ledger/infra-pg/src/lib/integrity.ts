/**
 * What the ledger's tables need beyond their definition, as SQL for the
 * migration that creates them.
 *
 * Needs Henson's line-by-line review.
 *
 * 1. Journals are written once. UPDATE, DELETE and TRUNCATE on `journals`
 *    and `journal_lines` are taken away from the app role, so no code path
 *    of a service can change the books, whatever it is asked to do.
 *
 * 2. A journal balances. A trigger refuses a transaction that would leave
 *    a journal with fewer than two lines or with debits that differ from
 *    its credits. It runs when the transaction commits, since a journal
 *    and its lines are written in several statements. The use cases check
 *    this before writing; the trigger holds whatever code writes.
 */
export interface LedgerIntegrityOptions {
  /** The schema the ledger's tables are in. */
  schema: string;
  /** The role services connect as. */
  appRole: string;
}

const identifier = (value: string, what: string): string => {
  if (!/^[a-z_][a-z0-9_]*$/.test(value)) {
    throw new Error(`${what} must be a plain lower-case identifier.`);
  }
  return value;
};

export const ledgerIntegrityStatements = (
  options: LedgerIntegrityOptions,
): string[] => {
  const schema = identifier(options.schema, 'Schema name');
  const role = identifier(options.appRole, 'Role name');
  return [
    `revoke update, delete, truncate on table ${schema}.journals from ${role}`,
    `revoke update, delete, truncate on table ${schema}.journal_lines from ${role}`,
    `create or replace function ${schema}.ledger_journal_balanced() returns trigger
language plpgsql as $$
declare
  journal uuid;
  line_count integer;
  debits numeric;
  credits numeric;
begin
  if tg_table_name = 'journals' then
    journal := new.id;
  else
    journal := new.journal_id;
  end if;
  select count(*), coalesce(sum(debit), 0), coalesce(sum(credit), 0)
    into line_count, debits, credits
    from ${schema}.journal_lines
    where journal_id = journal;
  if line_count < 2 or debits <> credits then
    raise exception 'journal % does not balance', journal
      using errcode = '23514', constraint = 'journals_balanced';
  end if;
  return null;
end;
$$`,
    `create constraint trigger journals_balanced
  after insert on ${schema}.journals
  deferrable initially deferred
  for each row execute function ${schema}.ledger_journal_balanced()`,
    `create constraint trigger journal_lines_balanced
  after insert on ${schema}.journal_lines
  deferrable initially deferred
  for each row execute function ${schema}.ledger_journal_balanced()`,
  ];
};
