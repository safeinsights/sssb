import type { Kysely, Transaction } from 'kysely'
import type { AnyAppPersonalData, PersonMatch } from '../core/personal-data'
import type { DbPort } from '../ports/db'
import type { PersonalDataRequestState } from './personal-data'
import { family } from './family'
import { IDS_PER_STATEMENT, insertLots, REQUEST_BYTES } from './insert-lots'
import type { DB } from './schema'

/**
 * The database reads of the replay after a backup restore (safeinsights/sssb#101, ADR-0016 decision 7;
 * `@sssb/kit/server-lib/personal-data`'s replay is the caller): what a tenant's database still says about the requests
 * its erasure log names, and every value in it that could name a person, which the replay hashes to find the people the
 * log says were erased. Internal.
 */

/** A column that names a person, by id or by address. `array`: a text[] column, each element a value. */
interface PersonColumn {
    table: string
    column: string
    match: PersonMatch
    array?: true
}

/**
 * The framework's columns that name a person: those `sssb_erase_person` (migration 0023, replaced by 0024, 0028, 0039, 0040 and 0043)
 * erases by them, and the request table's own subject (a restored database can hold a request that still names them,
 * an export's included).
 * A value only inside a JSON document (an audit row's `detail`, a job's `payload`) is not a candidate: the person it
 * names appears in one of these columns too, or there is nothing of theirs to find.
 */
export const FRAMEWORK_PERSON_COLUMNS: readonly PersonColumn[] = [
    { table: 'notifications', column: 'recipient_user_id', match: 'id' },
    { table: 'notification_prefs', column: 'user_id', match: 'id' },
    { table: 'people_directory', column: 'user_id', match: 'id' },
    { table: 'people_directory', column: 'email', match: 'email' },
    { table: 'personal_tokens', column: 'user_id', match: 'id' },
    { table: 'cli_login_codes', column: 'user_id', match: 'id' },
    { table: 'device_logins', column: 'user_id', match: 'id' },
    { table: 'agreement_acceptances', column: 'user_id', match: 'id' },
    { table: 'audit_events', column: 'actor_user_id', match: 'id' },
    { table: 'audit_events', column: 'actor_user_id', match: 'email' },
    { table: 'audit_events', column: 'subject_id', match: 'id' },
    { table: 'audit_events', column: 'subject_id', match: 'email' },
    { table: 'jobs', column: 'requested_by', match: 'id' },
    { table: 'job_schedules', column: 'created_by', match: 'id' },
    { table: 'webhook_endpoints', column: 'created_by', match: 'id' },
    { table: 'inbound_emails', column: 'from_email', match: 'email' },
    { table: 'inbound_emails', column: 'to_email', match: 'email' },
    { table: 'personal_data_requests', column: 'subject_user_id', match: 'id' },
    { table: 'personal_data_requests', column: 'subject_emails', match: 'email', array: true },
]

/** The app's columns that name a person: each inventory entry's `match` columns. */
export function inventoryPersonColumns(inventory: AnyAppPersonalData): PersonColumn[] {
    return inventory.tables.flatMap((entry) => {
        const { table, match } = entry as unknown as { table: string; match: Record<string, PersonMatch> }
        return Object.entries(match).map(([column, kind]) => ({ table, column, match: kind }))
    })
}

/**
 * How many fields one page of the candidate scan reads, at most: a page of a read takes this many divided by its
 * fields (its key and each of its columns), so no response nears the RDS Data API's 1 MB however many person columns a
 * table has. 4,000 is what the scan read before it took several columns at once, 2,000 values with their keys.
 */
const CANDIDATES_PAGE_FIELDS = 4_000

/** What can be a person's id: set, not a replacement already written, not a machine actor's (no colon). */
const PERSON_ID = /^[^:]+$/
/** What can be an address. */
const ADDRESS = /^[^@\s]+@[^@\s]+$/

/** Every distinct value in the tenant's person columns that could be an id, and every one (lower-cased) an address. */
export interface PersonCandidates {
    ids: ReadonlySet<string>
    emails: ReadonlySet<string>
}

/** Any table of the tenant, by name: the columns `PERSON_COLUMNS` and the inventory name are read untyped. */
type AnyTables = Kysely<Record<string, Record<string, unknown>>>

/**
 * Thrown by `personCandidates` when its `stop` says the deadline has passed between two reads: what it has read is part
 * of the tenant's values only, which must never be taken for "nothing of the person is left".
 */
class CandidateScanStoppedError extends Error {
    constructor() {
        super('SSSB personal data: the scan of the tenant for erased people stopped at its deadline')
        this.name = 'CandidateScanStoppedError'
    }
}

/**
 * One read of the candidate scan, and how it is paged. `key: 'id'` reads a table's rows by its `id` column, for a table
 * whose primary key is `id` alone (`family.idKeyedTables`: every framework table, and the tenant-table pattern an app's
 * migrations copy): every person column of the table in one pass (`columns`), each page an index range, so the table is
 * read in time linear in its rows, however many distinct values it holds. `key: 'value'` reads one column's distinct
 * values, paged by the value itself, for any other table: correct, but each page sorts what is left of the column, so
 * it is slow on a large table (safeinsights/sssb#401). An array column (the request table's addresses) is always in a table read by `id`.
 */
export interface PersonRead {
    table: string
    key: 'id' | 'value'
    /** Each column the read takes, with every kind of value it is listed under; a `value` read has one, not an array. */
    columns: readonly { column: string; array: boolean; matches: readonly PersonMatch[] }[]
}

/**
 * The scan's reads, in a fixed order: one per table that `hasId` says is keyed by `id` (or that has an array column),
 * with each of its columns once, for every kind it is listed under (an audit row's actor and subject can each be an id
 * or an address); one per column of any other table.
 */
export function personReads(columns: readonly PersonColumn[], hasId: (table: string) => boolean): PersonRead[] {
    const keyed = (table: string) => hasId(table) || columns.some((c) => c.table === table && c.array === true)
    const reads = new Map<
        string,
        { table: string; key: 'id' | 'value'; columns: Map<string, { array: boolean; matches: Set<PersonMatch> }> }
    >()
    for (const { table, column, match, array } of columns) {
        const key = keyed(table) ? ('id' as const) : ('value' as const)
        const name = key === 'id' ? JSON.stringify([table]) : JSON.stringify([table, column])
        const read = reads.get(name) ?? { table, key, columns: new Map() }
        const one = read.columns.get(column) ?? { array: array === true, matches: new Set<PersonMatch>() }
        one.matches.add(match)
        read.columns.set(column, one)
        reads.set(name, read)
    }
    return [...reads.values()].map(({ table, key, columns: taken }) => ({
        table,
        key,
        columns: [...taken].map(([column, { array, matches }]) => ({ column, array, matches: [...matches].sort() })),
    }))
}

/** Where a scan is: the read it is in (an index into its reads), and the last key it read there (null at its start). */
export interface ScanPosition {
    readIndex: number
    after: string | null
}

/**
 * The scan from `from` on, inside `trx` (a transaction `withTenant` scoped to `tenantId`), filtering the tenant
 * explicitly too (a superuser connection skips row-level security): each page's candidate values go to `visit`, each a
 * string that could be an id (`ids`) or an address, lower-cased (`emails`), as its read is listed. Returns null once
 * every read is done, or, when `stop` says so before a page (never before the first: a call always reads one), the
 * position to go on from. No read is cut short (safeinsights/sssb#101, C-H2). An array's elements are taken one by one,
 * and addresses lower-cased here, so no query needs an engine function (the database family fence).
 */
export async function scanPersonValues(
    trx: Transaction<DB>,
    tenantId: string,
    reads: readonly PersonRead[],
    from: ScanPosition,
    visit: (found: { ids: readonly string[]; emails: readonly string[] }) => void,
    stop: () => boolean = () => false,
    pageFields: number = CANDIDATES_PAGE_FIELDS,
): Promise<ScanPosition | null> {
    const any = trx as unknown as AnyTables
    let { readIndex, after } = from
    let first = true
    while (readIndex < reads.length) {
        const { table, key, columns } = reads[readIndex]!
        if (!first && stop()) return { readIndex, after }
        first = false
        const keyColumn = key === 'id' ? 'id' : columns[0]!.column
        const pageSize = Math.max(1, Math.floor(pageFields / (columns.length + 1)))
        const rows: Record<string, unknown>[] = await any
            .selectFrom(table)
            .select((eb) => [eb.ref(keyColumn).as('k'), ...columns.map(({ column }, n) => eb.ref(column).as(`v${n}`))])
            .$if(key === 'value', (qb) => qb.distinct())
            .where('tenant_id', '=', tenantId)
            .where((eb) => eb.or(columns.map(({ column }) => eb(column, 'is not', null))))
            .$if(after !== null, (qb) => qb.where(keyColumn, '>', after))
            .orderBy(keyColumn, 'asc')
            .limit(pageSize)
            .execute()
        const ids: string[] = []
        const emails: string[] = []
        for (const row of rows) {
            columns.forEach(({ array, matches }, n) => {
                const cell = row[`v${n}`]
                for (const value of array ? (Array.isArray(cell) ? cell : []) : [cell]) {
                    if (typeof value !== 'string' || value === '') continue
                    if (matches.includes('id') && PERSON_ID.test(value)) ids.push(value)
                    const lowered = value.toLowerCase()
                    if (matches.includes('email') && ADDRESS.test(lowered)) emails.push(lowered)
                }
            })
        }
        visit({ ids, emails })
        if (rows.length < pageSize) {
            readIndex += 1
            after = null
        } else {
            after = String(rows[rows.length - 1]!['k'])
        }
    }
    return null
}

/**
 * Every distinct value of the tenant that could name a person, read in one pass as `app_user` inside `withTenant`
 * (`scanPersonValues`, in pages of at most `pageFields` fields), the framework's tables and those `keyedById` names
 * paged by `id`.
 *
 * `stop`, checked before every read, says when to stop: it then throws `CandidateScanStoppedError`, having cut no read
 * short (safeinsights/sssb#101, C-H2).
 */
export async function personCandidates(
    db: DbPort,
    tenantId: string,
    columns: readonly PersonColumn[],
    pageFields: number = CANDIDATES_PAGE_FIELDS,
    stop: () => boolean = () => false,
    keyedById: ReadonlySet<string> = FRAMEWORK_TABLES,
): Promise<PersonCandidates> {
    const ids = new Set<string>()
    const emails = new Set<string>()
    if (stop()) throw new CandidateScanStoppedError()
    const reads = personReads(columns, (table) => keyedById.has(table))
    const left = await db.withTenant(tenantId, (trx) =>
        scanPersonValues(
            trx,
            tenantId,
            reads,
            { readIndex: 0, after: null },
            (found) => {
                for (const id of found.ids) ids.add(id)
                for (const email of found.emails) emails.add(email)
            },
            stop,
            pageFields,
        ),
    )
    if (left !== null) throw new CandidateScanStoppedError()
    return { ids, emails }
}

/** The framework's tables the scan reads, each with an `id` primary key. */
const FRAMEWORK_TABLES: ReadonlySet<string> = new Set(FRAMEWORK_PERSON_COLUMNS.map(({ table }) => table))

/** How many ids one query of `loggedRequestStates` takes: each held one answers under 90 bytes of the Data API's 1 MiB. */
const LOGGED_REQUESTS_CHUNK = 5_000

/** What the database says about a request a log entry names. */
export interface LoggedRequestRow {
    id: string
    state: PersonalDataRequestState
    pseudonym: string | null
    subjectUserId: string | null
}

/**
 * The tenant's erase requests among `ids`, or holding one of `pseudonyms`, in one query: each value is a parameter of
 * its own, so a caller hands it a few at a time (`REPLAY_BATCH`, ../server-lib/personal-data-replay.ts).
 */
export async function loggedRequests(
    db: DbPort,
    tenantId: string,
    ids: readonly string[],
    pseudonyms: readonly string[] = [],
): Promise<LoggedRequestRow[]> {
    if (ids.length === 0 && pseudonyms.length === 0) return []
    const rows = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('personal_data_requests')
            .select(['id', 'state', 'pseudonym', 'subject_user_id'])
            .where('tenant_id', '=', tenantId)
            .where('kind', '=', 'erase')
            .where((eb) =>
                eb.or([
                    ...(ids.length > 0 ? [eb('id', 'in', [...ids])] : []),
                    ...(pseudonyms.length > 0 ? [eb('pseudonym', 'in', [...pseudonyms])] : []),
                ]),
            )
            .execute(),
    )
    return rows.map((row) => ({
        id: row.id,
        state: row.state as PersonalDataRequestState,
        pseudonym: row.pseudonym,
        subjectUserId: row.subject_user_id,
    }))
}

/**
 * For the tenant's log entries `ids`: the states of the erase requests the tenant holds under them, in chunks of
 * `LOGGED_REQUESTS_CHUNK` in ONE transaction, `stop` checked before each chunk but the first (null once it says so);
 * and whether the tenant holds any replay progress, so a replay that finds nothing stale can delete what an earlier
 * one left (safeinsights/sssb#401).
 */
export async function loggedRequestStates(
    db: DbPort,
    tenantId: string,
    ids: readonly string[],
    stop: () => boolean = () => false,
): Promise<{ states: ReadonlyMap<string, PersonalDataRequestState>; progress: boolean } | null> {
    return db.withTenant(tenantId, async (trx) => {
        const states = new Map<string, PersonalDataRequestState>()
        for (let i = 0; i < ids.length; i += LOGGED_REQUESTS_CHUNK) {
            if (i > 0 && stop()) return null
            const rows = await trx
                .selectFrom('personal_data_requests')
                .select(['id', 'state'])
                .where('tenant_id', '=', tenantId)
                .where('kind', '=', 'erase')
                .where(family.idAmong('id', ids.slice(i, i + LOGGED_REQUESTS_CHUNK)))
                .execute()
            for (const row of rows) states.set(row.id, row.state as PersonalDataRequestState)
        }
        const progress = await trx
            .selectFrom('personal_data_replay_scans')
            .select('id')
            .where('tenant_id', '=', tenantId)
            .limit(1)
            .execute()
        return { states, progress: progress.length > 0 }
    })
}

/*
 * THE REPLAY'S PROGRESS across ticks (migration 0034, safeinsights/sssb#401): per tenant, the scan's position and the
 * stale entries it is looking for (its targets), each with what it has matched so far. The values a scan reads and
 * matches are sealed by the caller (`sealReplayValue`, ../server-lib/erasure-log.ts) before they reach these functions,
 * which store only what they are handed.
 */

/** A tenant's scan, as stored. */
export interface ReplayScanRow {
    /** A digest of the reads, in order: a scan whose plan differs starts again. */
    plan: string
    readIndex: number
    /** The last key read in the read `readIndex` names, sealed; null at its start. */
    afterSealed: string | null
    done: boolean
}

/** A target, as stored: a stale entry the replay read and verified, and what the scan matched to it, sealed. */
export interface ReplayTargetRow {
    requestId: string
    entry: unknown
    foundSealed: string | null
}

/**
 * The tenant's replay progress: its scan (null when none is under way) and its targets, in request id order. The scan's
 * row is locked while the targets are read, so the two agree: a target another replay adds (which starts the scan
 * again) is read with the scan it reset, never beside a scan still marked done for the targets before it.
 */
export async function readReplayProgress(
    db: DbPort,
    tenantId: string,
): Promise<{ scan: ReplayScanRow | null; targets: ReplayTargetRow[] }> {
    return db.withTenant(tenantId, async (trx) => ({
        scan: await scanRow(trx, tenantId, true),
        targets: await targetRows(trx, tenantId),
    }))
}

async function scanRow(trx: Transaction<DB>, tenantId: string, lock: boolean): Promise<ReplayScanRow | null> {
    const row = await trx
        .selectFrom('personal_data_replay_scans')
        .select(['plan', 'read_index', 'after_sealed', 'done'])
        .where('tenant_id', '=', tenantId)
        .$if(lock, (qb) => qb.$call(family.lockRow))
        .executeTakeFirst()
    return row ? { plan: row.plan, readIndex: row.read_index, afterSealed: row.after_sealed, done: row.done } : null
}

/** The most targets one page of `targetRows` reads. */
const TARGETS_PER_PAGE = 1_000
/**
 * The most bytes one page of `targetRows` answers with, but for a page of one target larger than that. The RDS Data API
 * answers with at most 1 MiB, in which each quote and backslash of an entry is escaped: 400 KiB stays under it with
 * every byte doubled, beside what wraps a thousand rows.
 */
const TARGET_BYTES_PER_PAGE = 400 * 1024

/**
 * Every target of the tenant, in request id order, a page at a time (safeinsights/sssb#1355): an entry holds a hash for
 * each address of its person, and what the scan matched grows with them, so a page is bounded by its size and not by a
 * count alone. The caller holds the lock on the scan's row (`scanRow`), which whoever adds, drops or matches a target
 * takes first: so no target changes between two pages, and all of them agree with the scan.
 */
async function targetRows(trx: Transaction<DB>, tenantId: string): Promise<ReplayTargetRow[]> {
    const targets: ReplayTargetRow[] = []
    for (let after: string | null = null; ; after = targets.at(-1)!.requestId) {
        const page = await trx
            .with('next', (qc) =>
                qc
                    .selectFrom('personal_data_replay_targets')
                    .select(['request_id', 'entry', 'found_sealed'])
                    .select((eb) =>
                        eb(
                            eb.fn<number>('octet_length', [eb.cast('entry', 'text')]),
                            '+',
                            eb.fn.coalesce(eb.fn<number>('octet_length', ['found_sealed']), eb.lit(0)),
                        ).as('bytes'),
                    )
                    .where('tenant_id', '=', tenantId)
                    .$if(after !== null, (qb) => qb.where('request_id', '>', after))
                    .orderBy('request_id')
                    .limit(TARGETS_PER_PAGE),
            )
            // Each with the bytes up to and with it, and how many there were to take.
            .with('sized', (qc) =>
                qc
                    .selectFrom('next')
                    .select(['request_id', 'entry', 'found_sealed', 'bytes'])
                    .select((eb) => [
                        eb.fn
                            .sum<number>('bytes')
                            .over((o) => o.orderBy('request_id'))
                            .as('up_to'),
                        eb.fn.countAll<string>().over().as('listed'),
                    ]),
            )
            .selectFrom('sized')
            .select(['request_id', 'entry', 'found_sealed', 'listed'])
            // The first whatever its size, so every page moves on.
            .where((eb) => eb.or([eb('up_to', '<=', eb.lit(TARGET_BYTES_PER_PAGE)), eb('up_to', '=', eb.ref('bytes'))]))
            .orderBy('request_id')
            .execute()
        for (const { request_id, entry, found_sealed } of page) {
            targets.push({ requestId: request_id, entry, foundSealed: found_sealed })
        }
        // The last page: all there was to take, and fewer than a page may hold.
        const listed = Number(page[0]?.listed ?? 0)
        if (page.length === listed && listed < TARGETS_PER_PAGE) return targets
    }
}

/** The tenant's scan row, created if missing (`plan`), and locked for the rest of the transaction. */
async function lockedScan(trx: Transaction<DB>, tenantId: string, plan: string): Promise<ReplayScanRow> {
    // Twice at most: another replay may delete the row (its tenant's last target gone) between the insert and the lock.
    for (let tries = 0; tries < 2; tries += 1) {
        await trx
            .insertInto('personal_data_replay_scans')
            .values({ tenant_id: tenantId, plan })
            .onConflict((oc) => oc.column('tenant_id').doNothing())
            .execute()
        const row = await scanRow(trx, tenantId, true)
        if (row) return row
    }
    throw new Error("SSSB personal data: the replay's scan row vanished as it was locked")
}

/** The most targets one insert holds: a restore may have undone a tenant's erasures by the hundred (./insert-lots.ts). */
const TARGETS_PER_INSERT = 250

/**
 * Adds `targets` (each a stale entry, read and verified) to the tenant's replay, with its scan's row locked. When any
 * is new, the scan starts again from its first read, since what it read before was not matched against it; what it
 * matched for the others stays. Returns how many were new.
 */
export async function addReplayTargets(
    db: DbPort,
    tenantId: string,
    plan: string,
    targets: readonly { requestId: string; entry: unknown }[],
): Promise<number> {
    if (targets.length === 0) return 0
    return db.withTenant(tenantId, async (trx) => {
        await lockedScan(trx, tenantId, plan)
        let added = 0
        const most = { rows: TARGETS_PER_INSERT, bytes: REQUEST_BYTES }
        // An entry travels as JSON text inside the request's own JSON.
        const entryBytes = ({ entry }: { entry: unknown }) => Buffer.byteLength(JSON.stringify(JSON.stringify(entry)))
        for (const lot of insertLots(targets, most, entryBytes)) {
            const inserted = await trx
                .insertInto('personal_data_replay_targets')
                .values(
                    lot.map(({ requestId, entry }) => ({
                        tenant_id: tenantId,
                        request_id: requestId,
                        entry: family.json(entry),
                    })),
                )
                .onConflict((oc) => oc.columns(['tenant_id', 'request_id']).doNothing())
                .returning('request_id')
                .execute()
            added += inserted.length
        }
        if (added > 0) {
            await trx
                .updateTable('personal_data_replay_scans')
                .set({ read_index: 0, after_sealed: null, done: false, updated_at: family.currentTime() })
                .where('tenant_id', '=', tenantId)
                .execute()
        }
        return added
    })
}

/**
 * Drops the tenant's targets among `requestIds` (each replayed, or no longer stale), and the tenant's scan with its
 * last target, with the scan's row locked.
 */
export async function dropReplayTargets(db: DbPort, tenantId: string, requestIds: readonly string[]): Promise<void> {
    if (requestIds.length === 0) return
    await db.withTenant(tenantId, async (trx) => {
        const scan = await scanRow(trx, tenantId, true)
        if (!scan) return
        for (let from = 0; from < requestIds.length; from += IDS_PER_STATEMENT) {
            await trx
                .deleteFrom('personal_data_replay_targets')
                .where('tenant_id', '=', tenantId)
                .where(family.idAmong('request_id', requestIds.slice(from, from + IDS_PER_STATEMENT)))
                .execute()
        }
        const left = await trx
            .selectFrom('personal_data_replay_targets')
            .select('request_id')
            .where('tenant_id', '=', tenantId)
            .limit(1)
            .execute()
        if (left.length === 0) {
            await trx.deleteFrom('personal_data_replay_scans').where('tenant_id', '=', tenantId).execute()
        }
    })
}

/** Deletes the tenant's whole replay progress: its scan and, with it, its targets. */
export async function clearReplayProgress(db: DbPort, tenantId: string): Promise<void> {
    await db.withTenant(tenantId, (trx) =>
        trx.deleteFrom('personal_data_replay_scans').where('tenant_id', '=', tenantId).execute(),
    )
}

/** What one slice of the scan leaves: where the scan is, and each target whose matches changed, sealed again. */
export interface ReplayScanSlice {
    plan: string
    readIndex: number
    afterSealed: string | null
    done: boolean
    found: ReadonlyMap<string, string>
}

/** The most targets one statement writes the matches of; `REQUEST_BYTES` bounds their size too. */
const MATCHES_PER_WRITE = 1_000
/** What a match adds to a request: its sealed text, which holds nothing JSON escapes, its request id and their quotes. */
const matchBytes = ({ sealed }: { sealed: string }) => sealed.length + 50

/**
 * One slice of the tenant's scan, in ONE transaction with the scan's row locked, so two replays never advance one scan
 * at once (the second waits, then goes on from where the first left it): `work` is handed the transaction, the scan as
 * stored and the targets as they are now, and returns where the scan is and what changed, which is written before the
 * transaction commits. Null when the tenant has no scan. The matches are written many to a statement: `work` may
 * return at its deadline, so a statement for each of a restore's thousands of people would run the server into its time
 * limit, and the slice would be lost whole, every tick (safeinsights/sssb#1355).
 */
export async function advanceReplayScan(
    db: DbPort,
    tenantId: string,
    work: (trx: Transaction<DB>, scan: ReplayScanRow, targets: readonly ReplayTargetRow[]) => Promise<ReplayScanSlice>,
): Promise<ReplayScanSlice | null> {
    return db.withTenant(tenantId, async (trx) => {
        const scan = await scanRow(trx, tenantId, true)
        if (!scan) return null
        const slice = await work(trx, scan, await targetRows(trx, tenantId))
        await trx
            .updateTable('personal_data_replay_scans')
            .set({
                plan: slice.plan,
                read_index: slice.readIndex,
                after_sealed: slice.afterSealed,
                done: slice.done,
                updated_at: family.currentTime(),
            })
            .where('tenant_id', '=', tenantId)
            .execute()
        const matches = [...slice.found].map(([requestId, sealed]) => ({ requestId, sealed }))
        for (const lot of insertLots(matches, { rows: MATCHES_PER_WRITE, bytes: REQUEST_BYTES }, matchBytes)) {
            await family.writeReplayMatches(trx, tenantId, lot)
        }
        return slice
    })
}
