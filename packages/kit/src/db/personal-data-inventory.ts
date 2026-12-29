import type { ExpressionBuilder, Transaction } from 'kysely'
import { personalData } from '@sssb/app-config/personal-data'
import type { AnyAppPersonalData, PersonEraseAction, PersonMatch } from '../core/personal-data'
import type { DbPort } from '../ports/db'
import { family } from './family'
import { personEraserSpecProblems, type PersonEraserSpec } from './person-eraser'
import { erasePersonFromTable, type PersonErasureInput } from './personal-data'
import { locksOnly } from './reads-only'
import { type Reading, readEveryRow } from './rows-in-pages'
import type { DB } from './schema'

/**
 * THE INVENTORY'S EXECUTOR (safeinsights/sssb#101, ADR-0016): cuts a person out of every APP table the app's
 * personal-data inventory (`@sssb/app-config/personal-data`) lists. The framework's own tables are `erasePersonRows`'
 * (`./personal-data.ts`); the app's own hook is the request service's to call. Internal: the request service and the
 * conformance check call it, no app does.
 *
 * WHAT IT DOES, the same as an app's generated eraser (`./person-eraser.ts`), so the two never disagree. A row MATCHES
 * the person when any `match` column names them: an `id` column equal to their id, an `email` column equal to one of
 * their addresses ignoring case.
 *
 * - `rows: 'delete'` deletes the matching rows;
 * - `rows: 'keep'` updates them: a MATCH column is replaced only where it names the person (a row that names them in one
 *   column and someone else in another keeps the other person), and every other `erase` column on every matching row;
 * - `pseudonym` writes `input.pseudonym`, `unlinked` `input.unlinked`, `blank` the empty string, `null` NULL.
 *
 * HOW. An entry with `eraser: 'generated'` (an append-only table that refuses `app_user` the write) goes through the
 * function its migration generated (`erasePersonFromTable`). Every other entry is written by `app_user`, in ONE
 * `withTenant` for all of them, so they land together or not at all. Each statement filters `tenant_id` explicitly as
 * well as relying on the table's policy: a superuser connection (pglite's, a local owner's) skips even FORCED row-level
 * security.
 *
 * It refuses, before it writes anything, what the generated erasers refuse: an entry `personEraserSpecProblems` faults
 * (the framework's tables, a keep without every match column in `erase`, ...), a replacement that is not
 * `erased:<uuid>`, two equal ones, an id that is empty, already a replacement or a machine actor's, an address that is
 * not one; and, inside the transaction, unless an erase request of the tenant in `running` or `settling` names this
 * person, these addresses and these replacements (what the generated erasers check in the database), so a stray call
 * cannot erase anyone.
 *
 * `locks` is the app's `lock` hook, bound by the request service (safeinsights/sssb#1348): `take` takes the app's row
 * locks first thing in the `withTenant` of the plain entries, when that transaction holds no row lock yet, and `taken` is
 * called once they are held and the transaction is known to be where it was. The running request is looked for AFTER the
 * hook, with the role it is read as: a hook that moved the transaction to another tenant finds no request, where every
 * table's statement would have matched nothing and the erasure ended done; and one that moved it to another role is refused,
 * since the tables are erased as `app_user` or not at all. So a call no request is
 * running for takes the locks before it is refused, which changes nothing and lets go of them. `take` gets a transaction
 * that sends only reads (`locksOnly`). With no plain entry there is no such transaction, and it is not called.
 *
 * Idempotent: a second call with the same input matches nothing (every match column of a kept row was replaced) and
 * reports 0 for every table. Returns the rows changed or deleted per table, keyed by table, in the inventory's order.
 * Throws what the database throws.
 */
export async function eraseInventoryTables(
    db: DbPort,
    tenantId: string,
    input: PersonErasureInput,
    inventory: AnyAppPersonalData = personalData,
    locks?: InventoryLocks,
): Promise<Readonly<Record<string, number>>> {
    const entries = inventory.tables.map(specOf)
    const problems = [...inputProblems(input), ...entryProblems(entries)]
    if (problems.length > 0) throw new Error(`SSSB personal data: ${problems.join('; ')}`)

    const counts: Record<string, number> = {}
    const plain = entries.filter((entry) => !entry.generated)
    const generated = entries.filter((entry) => entry.generated)
    const emails = [...new Set(input.emails.map((address) => address.toLowerCase()))]

    if (plain.length > 0) {
        await db.withTenant(tenantId, async (trx) => {
            if (locks) await locks.take(locksOnly(trx))
            await requireRunningRequest(trx, tenantId, input, emails, locks !== undefined)
            locks?.taken?.()
            for (const entry of plain)
                counts[entry.spec.table] = await eraseFromTable(trx, tenantId, entry.spec, input, emails)
        })
    }
    for (const entry of generated) {
        counts[entry.spec.table] = await erasePersonFromTable(db, tenantId, entry.spec.table, input)
    }
    return Object.fromEntries(entries.map((entry) => [entry.spec.table, counts[entry.spec.table] ?? 0]))
}

/** The app's `lock` hook, as {@link eraseInventoryTables} takes it. */
export interface InventoryLocks {
    take: (trx: Transaction<DB>) => Promise<unknown>
    taken?: () => void
}

/** One inventory entry, as the eraser spec it is, and whether the table's migration generated its eraser. */
interface InventoryEntry {
    spec: PersonEraserSpec
    generated: boolean
}

function specOf(entry: AnyAppPersonalData['tables'][number]): InventoryEntry {
    // The entry's columns are typed against the app's schema; the spec takes them as plain names.
    const loose = entry as unknown as {
        table: string
        match: Record<string, PersonMatch>
        erase?: Record<string, PersonEraseAction>
        rows: 'keep' | 'delete'
        eraser?: 'generated'
    }
    const spec: PersonEraserSpec =
        loose.rows === 'delete'
            ? { table: loose.table, match: { ...loose.match }, rows: 'delete' }
            : { table: loose.table, match: { ...loose.match }, erase: { ...loose.erase }, rows: loose.rows }
    return { spec, generated: loose.eraser === 'generated' }
}

const REPLACEMENT = /^erased:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ADDRESS = /^[^@\s]+@[^@\s]+$/

/** What the generated erasers refuse in the input, read here before anything is written. */
function inputProblems(input: PersonErasureInput): string[] {
    const problems: string[] = []
    if (!REPLACEMENT.test(input.pseudonym) || !REPLACEMENT.test(input.unlinked)) {
        problems.push('each replacement must be erased:<uuid>, in lower case')
    } else if (input.pseudonym === input.unlinked) {
        problems.push('the pseudonym and the unlinked token must differ')
    }
    if (typeof input.userId !== 'string' || input.userId === '' || input.userId.includes(':')) {
        problems.push(
            "the person's id must be set, must not be a replacement already written, and must not be a machine actor's (no colon)",
        )
    }
    if (input.emails.some((address) => typeof address !== 'string' || !ADDRESS.test(address))) {
        problems.push('every address must look like one (local@domain)')
    }
    return problems
}

/** Each entry's spec problems, named by table, and a table listed twice. */
function entryProblems(entries: readonly InventoryEntry[]): string[] {
    const problems: string[] = []
    const seen = new Set<string>()
    for (const { spec } of entries) {
        if (seen.has(spec.table)) problems.push(`\`${spec.table}\` is listed twice in the inventory`)
        seen.add(spec.table)
        for (const problem of personEraserSpecProblems(spec))
            problems.push(`inventory entry \`${spec.table}\`: ${problem}`)
    }
    return problems
}

/**
 * Refuses unless an erase request of the tenant in `running` or `settling` names this person, these addresses (a subset
 * of its own, ignoring case) and these replacements: the check every generated eraser makes in the database. After a
 * `lock` hook (`afterLocks`), the same statement also says which role it ran as, and any but `app_user` is refused.
 */
async function requireRunningRequest(
    trx: Transaction<DB>,
    tenantId: string,
    input: PersonErasureInput,
    emails: readonly string[],
    afterLocks: boolean,
): Promise<void> {
    const requests = await trx
        .selectFrom('personal_data_requests')
        .select(['subject_emails'])
        .$if(afterLocks, (query) => query.select(family.inTenantRole().as('in_role')))
        .where('tenant_id', '=', tenantId)
        .where('kind', '=', 'erase')
        .where('state', 'in', ['running', 'settling'])
        .where('subject_user_id', '=', input.userId)
        .where('pseudonym', '=', input.pseudonym)
        .where('unlinked', '=', input.unlinked)
        .execute()
    if (requests.some((request) => afterLocks && request.in_role !== true)) {
        throw new Error('SSSB personal data: the `lock` hook moved its transaction to another role')
    }
    const covers = requests.some((request) => {
        const known = new Set((request.subject_emails ?? []).map((address) => address.toLowerCase()))
        return emails.every((address) => known.has(address))
    })
    if (!covers) {
        throw new Error(
            'SSSB personal data: no running erase request of this tenant names this person, these addresses and these replacements' +
                (afterLocks ? '; was the transaction moved to another tenant by the `lock` hook?' : ''),
        )
    }
}

// The app's tables are named at run time, so the statements are built over an untyped view of the transaction. Every
// name is a plain identifier (`personEraserSpecProblems` checked it), and every value a bound parameter.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Transaction<any>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LooseBuilder = ExpressionBuilder<any, any>

/** The condition under which `column` names the person; `null` when it cannot (an `email` column, no addresses). */
function matches(
    eb: LooseBuilder,
    table: string,
    column: string,
    how: PersonMatch,
    input: { userId: string },
    emails: readonly string[],
) {
    const ref = eb.ref(`${table}.${column}`)
    if (how === 'id') return eb(ref, '=', input.userId)
    if (emails.length === 0) return null
    return eb(eb.fn('lower', [ref]), 'in', [...emails])
}

/** Every condition under which a row of the table names the person, OR-ed; `false` when none can. */
function anyMatch(eb: LooseBuilder, spec: PersonEraserSpec, input: { userId: string }, emails: readonly string[]) {
    const conditions = Object.entries(spec.match)
        .map(([column, how]) => matches(eb, spec.table, column, how, input, emails))
        .filter((condition) => condition !== null)
    return conditions.length === 0 ? eb.lit(false) : eb.or(conditions)
}

/** What `action` writes, as a value. */
function replacement(eb: LooseBuilder, action: PersonEraseAction, input: PersonErasureInput) {
    switch (action) {
        case 'pseudonym':
            return eb.val(input.pseudonym)
        case 'unlinked':
            return eb.val(input.unlinked)
        case 'blank':
            return eb.val('')
        case 'null':
            return eb.val(null)
    }
}

/** One plain entry's statement, inside the caller's tenant transaction; returns the rows it changed or deleted. */
async function eraseFromTable(
    trx: Transaction<DB>,
    tenantId: string,
    spec: PersonEraserSpec,
    input: PersonErasureInput,
    emails: readonly string[],
): Promise<number> {
    const loose = trx as unknown as Loose
    const tenant = `${spec.table}.tenant_id`
    if (spec.rows === 'delete') {
        const result = await loose
            .deleteFrom(spec.table)
            .where(tenant, '=', tenantId)
            .where((eb) => anyMatch(eb, spec, input, emails))
            .executeTakeFirst()
        return Number(result.numDeletedRows)
    }
    const erase = spec.erase
    const result = await loose
        .updateTable(spec.table)
        .set((eb) =>
            Object.fromEntries(
                Object.entries(erase).map(([column, action]) => {
                    const how = spec.match[column]
                    const value = replacement(eb, action, input)
                    if (how === undefined) return [column, value]
                    const named = matches(eb, spec.table, column, how, input, emails)
                    // A match column that cannot name the person (an address column, no addresses) is left as it is.
                    if (named === null) return [column, eb.ref(`${spec.table}.${column}`)]
                    return [
                        column,
                        eb
                            .case()
                            .when(named)
                            .then(value)
                            .else(eb.ref(`${spec.table}.${column}`))
                            .end(),
                    ]
                }),
            ),
        )
        .where(tenant, '=', tenantId)
        .where((eb) => anyMatch(eb, spec, input, emails))
        .executeTakeFirst()
    return Number(result.numUpdatedRows)
}

/** A section name: what a section's file is named by (`sections/<section>.json`) and its labels are keyed by. */
export const EXPORT_SECTION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

/** One inventory entry's part of a person's copy: its section, and the rows that name the person, its columns only. */
export interface InventoryExport {
    table: string
    section: string
    rows: Record<string, unknown>[]
}

/**
 * THE INVENTORY'S READER for a person's copy of their data: for each entry, its `export.columns` of every row of its
 * table that names the person, matched as the executor matches (an `id` column equal to their id, an `email` column equal
 * to one of their addresses ignoring case), in the inventory's order. Read as `app_user` in ONE `withTenant`, each
 * statement filtering `tenant_id` explicitly as the executor's do. A table whose primary key is `id` alone
 * (`family.idKeyedTables`) is read in pages by it, in its order, so however much the person has is read
 * (./rows-in-pages.ts says what the pages guarantee). Any other is read whole, in one statement: the RDS Data API
 * refuses it past 1 MiB, and the copy then fails, naming the table. `reading` is told before each statement.
 *
 * It refuses, before it reads, an entry the executor would refuse (`personEraserSpecProblems`), one with no `export`, a
 * section that is not a name (`EXPORT_SECTION`), and an export column that is not a plain identifier, or none.
 */
export async function readInventoryExport(
    db: DbPort,
    tenantId: string,
    person: { userId: string; emails: readonly string[] },
    inventory: AnyAppPersonalData = personalData,
    reading: Reading = () => undefined,
): Promise<InventoryExport[]> {
    const entries = inventory.tables.map((entry) => ({ ...specOf(entry), part: exportPartOf(entry) }))
    const problems = entryProblems(entries)
    for (const { spec, part } of entries) {
        if (part === null) {
            problems.push(
                `inventory entry \`${spec.table}\`: \`export\` is required (a table that names a person goes into their copy)`,
            )
            continue
        }
        if (typeof part.section !== 'string' || !EXPORT_SECTION.test(part.section)) {
            problems.push(`inventory entry \`${spec.table}\`: export.section must be a name (${EXPORT_SECTION.source})`)
        }
        if (part.columns.length === 0)
            problems.push(`inventory entry \`${spec.table}\`: export.columns names no column`)
        for (const column of part.columns) {
            if (!/^[a-z_][a-z0-9_]*$/.test(column)) {
                problems.push(
                    `inventory entry \`${spec.table}\`: the export column \`${column}\` is not a plain identifier`,
                )
            }
        }
    }
    if (typeof person.userId !== 'string' || person.userId === '' || person.userId.includes(':')) {
        problems.push("the person's id must be set, and must not be a replacement or a machine actor's (no colon)")
    }
    if (problems.length > 0) throw new Error(`SSSB personal data: ${problems.join('; ')}`)
    if (entries.length === 0) return []
    const emails = [...new Set(person.emails.map((address) => address.toLowerCase()))]
    return db.withTenant(tenantId, async (trx) => {
        const loose = trx as unknown as Loose
        const out: InventoryExport[] = []
        const keyed = await family.idKeyedTables(
            trx,
            entries.map(({ spec }) => spec.table),
        )
        for (const { spec, part } of entries) {
            if (part === null) continue
            const query = () =>
                loose
                    .selectFrom(spec.table)
                    .select(part.columns.map((column) => `${spec.table}.${column}`))
                    .where(`${spec.table}.tenant_id`, '=', tenantId)
                    .where((eb) => anyMatch(eb, spec, person, emails))
            let rows: Record<string, unknown>[]
            if (keyed.has(spec.table)) {
                const key = `${spec.table}.id`
                rows = await readEveryRow({ name: spec.table, trx: loose, query, columns: part.columns, key }, reading)
            } else {
                reading(spec.table)
                rows = (await query().execute()) as Record<string, unknown>[]
            }
            out.push({ table: spec.table, section: part.section, rows })
        }
        return out
    })
}

/** An entry's export part, its columns read as plain names; null when it has none. */
function exportPartOf(entry: AnyAppPersonalData['tables'][number]): { section: string; columns: string[] } | null {
    const loose = (entry as unknown as { export?: { section?: unknown; columns?: unknown } | null }).export
    if (loose === null || loose === undefined || typeof loose !== 'object') return null
    const columns = Array.isArray(loose.columns) ? loose.columns.map(String) : []
    return { section: loose.section as string, columns }
}
