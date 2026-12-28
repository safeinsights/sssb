import { AssertionError } from 'node:assert'
import { type QueryExecutorProvider, sql } from 'kysely'
import type { DbPort } from '../ports/db'

/**
 * `expectPersonErased` (`@sssb/kit/testing`, safeinsights/sssb#101, ADR-0016): an app's own test asserts with it that an
 * erasure (`erasePerson`, ./erase-person.ts, runs one) left nothing of a person in the tenant, and the conformance suite's
 * `personal-data` check runs the same scan after erasing each seed person.
 *
 * THE SCAN reads the catalog, never a list: every column of every table, in every schema but Postgres's own, whose type
 * holds text (`text`, `varchar`, `char`, `citext`, `json`, `jsonb`, a domain over one of them, or an array of one), so a
 * table or a column the app added yesterday is scanned too. Rows are read in the tenant (`tenant_id`, compared as text);
 * a table without that column (`tenants`, say) is read whole. A value HOLDS the person when it contains their id (as
 * written) or one of their addresses (ignoring case), standing alone: not run on into a longer id or address
 * (`person-1` is not held by `person-10`). A json value is read as its text, so a match anywhere inside a document counts.
 *
 * Pass the database port, whose `getDb()` is the OWNER's handle, or that handle itself (the one that migrates; pglite's
 * superuser in a unit test): row-level security would hide the tenant's rows from `app_user`, and the scan would find
 * nothing because it could read nothing.
 */

/** The person an erasure was about: their id and their addresses. */
export interface ErasedAccount {
    readonly id: string
    readonly emails: readonly string[]
}

/** One column that still holds the person: where, which of their values, and in how many rows. */
export interface PersonTrace {
    readonly schema: string
    readonly table: string
    readonly column: string
    /** `id`, or the address found (as the account gives it). */
    readonly holds: string
    readonly rows: number
}

/** A column of the catalog whose values the scan reads as text. */
export interface TextColumn {
    readonly schema: string
    readonly table: string
    readonly column: string
    /** Whether the column's table has a `tenant_id` column. */
    readonly tenantScoped: boolean
}

/**
 * Every column the scan reads: in every table (`r`, `p`) of every schema but `pg_catalog`, `information_schema` and
 * Postgres's toast and temporary ones, whose type, a domain's base type or an array's element type is text-like.
 */
export async function textColumns(db: QueryExecutorProvider): Promise<TextColumn[]> {
    const { rows } = await sql<{ schema: string; table: string; column: string; tenant_scoped: boolean }>`
        SELECT n.nspname AS schema, c.relname AS table, a.attname AS column,
               EXISTS (SELECT 1 FROM pg_catalog.pg_attribute ta
                       WHERE ta.attrelid = c.oid AND ta.attname = 'tenant_id' AND ta.attnum > 0
                         AND NOT ta.attisdropped) AS tenant_scoped
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
        LEFT JOIN pg_catalog.pg_type d ON d.oid = NULLIF(t.typbasetype, 0)
        LEFT JOIN pg_catalog.pg_type e ON t.typcategory = 'A' AND e.oid = NULLIF(t.typelem, 0)
        WHERE c.relkind IN ('r', 'p')
          AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname !~ '^pg_(toast|temp)'
          AND COALESCE(e.typname, d.typname, t.typname) IN ('text', 'varchar', 'bpchar', 'citext', 'json', 'jsonb')
        ORDER BY 1, 2, 3
    `.execute(db)
    return rows.map((row) => ({
        schema: row.schema,
        table: row.table,
        column: row.column,
        tenantScoped: row.tenant_scoped,
    }))
}

/** Characters that run an id on (`person-1` → `person-10`, `user_2` → `user_2x`). */
const ID_RUN = 'A-Za-z0-9_-'

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * What of `account` a text holds: `id` and each address it contains standing alone (an address ignoring case, not run
 * on by more of a local part before it or more of a domain after it). Returns the account's values found, in its order.
 */
export function personFinder(account: ErasedAccount): (text: string) => string[] {
    const needles: { holds: string; pattern: RegExp }[] = []
    if (account.id !== '') {
        needles.push({
            holds: 'id',
            pattern: new RegExp(`(?<![${ID_RUN}])${escaped(account.id)}(?![${ID_RUN}])`),
        })
    }
    for (const email of new Set(account.emails)) {
        if (email === '') continue
        needles.push({
            holds: email,
            pattern: new RegExp(`(?<![A-Za-z0-9._%+-])${escaped(email)}(?![A-Za-z0-9-]|\\.[A-Za-z0-9])`, 'i'),
        })
    }
    return (text) => needles.filter((needle) => needle.pattern.test(text)).map((needle) => needle.holds)
}

/**
 * Every column of the tenant that still holds the person (see the module's comment); empty when none does. `tenantId`
 * null reads every table whole, every tenant's rows included.
 */
async function findPersonTraces(
    db: QueryExecutorProvider,
    tenantId: string | null,
    account: ErasedAccount,
): Promise<PersonTrace[]> {
    const find = personFinder(account)
    const lowered = [...new Set(account.emails.map((email) => email.toLowerCase()).filter((email) => email !== ''))]
    if (account.id === '' && lowered.length === 0) return []
    const traces: PersonTrace[] = []
    for (const { schema, table, column, tenantScoped } of await textColumns(db)) {
        const value = sql<string>`${sql.id(column)}::text`
        // A cheap filter in the database: only values that contain a needle at all come back, to be judged here.
        const contains = [
            ...(account.id === '' ? [] : [sql<boolean>`pg_catalog.strpos(${value}, ${account.id}) > 0`]),
            ...lowered.map((email) => sql<boolean>`pg_catalog.strpos(pg_catalog.lower(${value}), ${email}) > 0`),
        ]
        const inTenant = tenantScoped && tenantId !== null ? sql`AND ${sql.id('tenant_id')}::text = ${tenantId}` : sql``
        const { rows } = await sql<{ value: string }>`
            SELECT ${value} AS value FROM ${sql.id(schema, table)}
            WHERE (${sql.join(contains, sql` OR `)}) ${inTenant}
        `.execute(db)
        const counts = new Map<string, number>()
        for (const row of rows) {
            for (const holds of find(row.value)) counts.set(holds, (counts.get(holds) ?? 0) + 1)
        }
        for (const [holds, count] of counts) traces.push({ schema, table, column, holds, rows: count })
    }
    return traces
}

/** One trace, as a line of the assertion's message. */
const traceLine = (trace: PersonTrace): string =>
    `${trace.schema}.${trace.table}.${trace.column} holds ${trace.holds === 'id' ? 'their id' : trace.holds} ` +
    `(${trace.rows} row${trace.rows === 1 ? '' : 's'})`

/**
 * Asserts that no column of the tenant still holds the person's id or any of their addresses (see the module's comment),
 * or throws an `AssertionError` naming each table and column that does. `db` is the database port, as `erasePerson` takes
 * it, or the owner's handle, which row-level security does not filter.
 */
export async function expectPersonErased(
    db: DbPort | QueryExecutorProvider,
    tenantId: string,
    account: ErasedAccount,
): Promise<void> {
    const traces = await findPersonTraces('getDb' in db ? db.getDb() : db, tenantId, account)
    if (traces.length === 0) return
    throw new AssertionError({
        message:
            `expected the tenant to hold nothing of ${account.id}, but ${traces.length} column` +
            `${traces.length === 1 ? ' still does' : 's still do'}:\n  ${traces.map(traceLine).join('\n  ')}`,
        actual: traces,
        expected: [],
        operator: 'expectPersonErased',
    })
}
