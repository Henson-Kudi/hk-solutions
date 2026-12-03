import type { ClientBase } from 'pg';

/**
 * What PostgreSQL itself says a schema contains, as sorted lines of text.
 * Two databases with the same description have the same tables, columns,
 * constraints, indexes, policies, triggers, functions, owners and grants.
 *
 * Columns are listed by name, not by position: a column added by a later
 * migration comes last in the table, wherever its definition puts it.
 */
export interface SchemaDescription {
  tables: string[];
  columns: string[];
  constraints: string[];
  indexes: string[];
  policies: string[];
  triggers: string[];
  functions: string[];
  grants: string[];
}

const lines = async (
  client: ClientBase,
  query: string,
  schema: string,
): Promise<string[]> =>
  (await client.query<{ line: string }>(query, [schema])).rows.map(
    (row) => row.line,
  );

export const describeSchema = async (
  client: ClientBase,
  schema: string,
): Promise<SchemaDescription> => ({
  tables: await lines(
    client,
    `select c.relname || ': owner ' || pg_get_userbyid(c.relowner)
            || ', row security ' || c.relrowsecurity
            || ', forced ' || c.relforcerowsecurity as line
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and c.relkind in ('r', 'p')
      order by 1`,
    schema,
  ),
  columns: await lines(
    client,
    `select c.relname || '.' || a.attname || ': '
            || format_type(a.atttypid, a.atttypmod)
            || case when a.attnotnull then ' not null' else '' end
            || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), '')
            || case when a.attidentity <> '' then ' identity ' || a.attidentity::text else '' end
            || case when a.attgenerated <> '' then ' generated ' || a.attgenerated::text else '' end
            as line
       from pg_attribute a
       join pg_class c on c.oid = a.attrelid
       join pg_namespace n on n.oid = c.relnamespace
       left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where n.nspname = $1 and c.relkind in ('r', 'p')
        and a.attnum > 0 and not a.attisdropped
      order by 1`,
    schema,
  ),
  constraints: await lines(
    client,
    `select c.relname || '.' || k.conname || ': ' || pg_get_constraintdef(k.oid) as line
       from pg_constraint k
       join pg_class c on c.oid = k.conrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1
      order by 1`,
    schema,
  ),
  indexes: await lines(
    client,
    `select tablename || '.' || indexname || ': ' || indexdef as line
       from pg_indexes where schemaname = $1
      order by 1`,
    schema,
  ),
  policies: await lines(
    client,
    `select tablename || '.' || policyname || ': ' || permissive || ' ' || cmd
            || ' to ' || array_to_string(roles, ',')
            || ' using ' || coalesce(qual, '-')
            || ' with check ' || coalesce(with_check, '-') as line
       from pg_policies where schemaname = $1
      order by 1`,
    schema,
  ),
  triggers: await lines(
    client,
    `select c.relname || '.' || t.tgname || ': ' || pg_get_triggerdef(t.oid) as line
       from pg_trigger t
       join pg_class c on c.oid = t.tgrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and not t.tgisinternal
      order by 1`,
    schema,
  ),
  functions: await lines(
    client,
    `select p.proname || ': ' || pg_get_functiondef(p.oid) as line
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = $1
      order by 1`,
    schema,
  ),
  grants: await lines(
    client,
    `select table_name || ': ' || grantee || ' may '
            || string_agg(privilege_type, ', ' order by privilege_type) as line
       from information_schema.role_table_grants
      where table_schema = $1
      group by table_name, grantee
      order by 1`,
    schema,
  ),
});
