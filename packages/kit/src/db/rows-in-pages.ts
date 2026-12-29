import type { SelectQueryBuilder, Transaction } from 'kysely'
import { family } from './family'

/**
 * EVERY ROW OF A READ, HOWEVER MANY AND HOWEVER LARGE (safeinsights/sssb#1378): for what must be read complete, a
 * person's copy of their data above all. The RDS Data API answers with at most 1 MiB, so a read is made in pages, each
 * bounded by the size of its answer, and a row too large for one answer is read in pieces. The same on every transport.
 * Internal.
 *
 * WHAT THE PAGES GUARANTEE, in one transaction at READ COMMITTED, where each statement sees what has been committed by
 * then: the pages follow a unique column that a row keeps, so no row is read twice, and every row that was there from the
 * first page to the last, and was the query's throughout, is read. Each row is one version of itself: a row read in pieces is held to
 * a fingerprint of what is read of it, and is read again from the start when it changed meanwhile. A row written after
 * its page was read is not seen. Two pages may see two moments, as two tables' reads always did.
 */

// The rows are read by columns named at run time (an app's inventory), over an untyped view of the transaction.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Transaction<any>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rows = SelectQueryBuilder<any, any, any>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

export interface PagedRead {
    /** What the read is of, for `reading`: the table's name. */
    name: string
    /** The transaction the read is made in. */
    trx: Loose
    /** The query on it, selecting every one of `columns` by that name, neither ordered nor limited. */
    query: () => Rows
    /** The names of what `query` selects, each a plain identifier not opening with `sssb_`. */
    columns: readonly string[]
    /** The column the pages follow, qualified: unique among the query's rows, never null, and never changed in a row. */
    key: string
    /** A `timestamptz` column, qualified, to order the rows by, then by the key. Without it they come in the key's order. */
    orderBy?: string
}

/** Told before each statement of a read, with the read's name: to say where a copy stopped, or to stop it by throwing. */
export type Reading = (name: string) => void

/** The most rows of one page. */
const ROWS_PER_PAGE = 2_000
/** The fewest rows a page may take, once a page of large ones has made the next take fewer. */
const LEAST_PER_PAGE = 20
/** The most bytes of one page, counted as an answer holds it (`family.jsonBytes`): the Data API's is at most 1 MiB. */
const BYTES_PER_PAGE = 800 * 1024
/** What an answer adds to each value: its kind, its quotes and a comma. */
const VALUE_BYTES = 24
/** The most bytes of one piece of a value: about 820,000 in base64, whose lines each end with an escaped newline. */
const BYTES_PER_PIECE = 600_000
/** How often a row that keeps changing while it is read in pieces is started again. */
const LARGE_ROW_TRIES = 5

/** Every row of `read`, in its order. */
export async function readEveryRow(read: PagedRead, reading: Reading = () => undefined): Promise<Row[]> {
    const { columns, key, orderBy } = read
    const rows: { row: Row; at: string; key: string }[] = []
    for (let after: unknown = null, take = ROWS_PER_PAGE; ;) {
        reading(read.name)
        const page: Row[] = await read
            .query()
            .select((eb) => eb.ref(key).as('sssb_key'))
            .$if(orderBy !== undefined, (qb) => qb.select(family.instantText(orderBy!).as('sssb_at')))
            .$if(after !== null, (qb) => qb.where(key, '>', after))
            .orderBy(key)
            .limit(take)
            .$call((next) => sizedPage(read, next))
            .execute()
        for (const found of page) {
            const row = found['sssb_large']
                ? await readLargeRow(read, found['sssb_key'], reading)
                : Object.fromEntries(columns.map((column) => [column, found[column]]))
            if (row) rows.push({ row, at: orderBy ? String(found['sssb_at']) : '', key: String(found['sssb_key']) })
        }
        // The last page: all there was to take, and fewer than a page may hold.
        const listed = Number(page[0]?.['sssb_listed'] ?? 0)
        if (page.length === listed && listed < take) break
        after = page.at(-1)!['sssb_key']
        // Every row a page may take is measured, so the next takes no more than twice what fitted.
        take = Math.min(ROWS_PER_PAGE, Math.max(LEAST_PER_PAGE, 2 * page.length))
    }
    if (orderBy) rows.sort((a, b) => compare(a.at, b.at) || compare(a.key, b.key))
    return rows.map(({ row }) => row)
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * `next`, the rows a page may take, cut where its answer would pass `BYTES_PER_PAGE`, with how many there were to take.
 * A row that is larger than that by itself comes alone, `sssb_large` and with none of its values.
 */
function sizedPage({ trx, columns, orderBy }: PagedRead, next: Rows): Rows {
    const passed = ['sssb_key', ...(orderBy ? ['sssb_at'] : [])]
    const fixed = VALUE_BYTES * (columns.length + 5) + 80
    const sized = trx
        .selectFrom(next.as('next'))
        .select([...passed, ...columns])
        .select((eb) =>
            columns
                .map((column) => eb.ref(column))
                .reduce((sum, ref) => eb(sum, '+', family.jsonBytes(ref)), eb.lit(fixed) as never)
                .as('sssb_bytes'),
        )
    const counted = trx
        .selectFrom(sized.as('sized'))
        .select([...passed, ...columns, 'sssb_bytes'])
        .select((eb) => [
            eb.fn
                .sum('sssb_bytes')
                .over((o) => o.orderBy('sssb_key'))
                .as('sssb_up_to'),
            eb.fn.countAll().over().as('sssb_listed'),
        ])
    return trx
        .selectFrom(counted.as('counted'))
        .select([...passed, 'sssb_listed'])
        .select((eb) => [
            eb('sssb_bytes', '>', eb.lit(BYTES_PER_PAGE)).as('sssb_large'),
            ...columns.map((column) =>
                eb.case().when('sssb_bytes', '<=', eb.lit(BYTES_PER_PAGE)).then(eb.ref(column)).end().as(column),
            ),
        ])
        .where((eb) =>
            eb.or([eb('sssb_up_to', '<=', eb.lit(BYTES_PER_PAGE)), eb('sssb_up_to', '=', eb.ref('sssb_bytes'))]),
        )
        .orderBy('sssb_key')
}

/**
 * The row of `read` whose key is `key`, a column at a time, a large one in pieces; null when it is gone. Each statement
 * asks for the row only while its fingerprint is what it was at the first, so what is put together is one version of it.
 */
async function readLargeRow(read: PagedRead, key: unknown, reading: Reading): Promise<Row | null> {
    const { columns } = read
    const one = () => read.trx.selectFrom(read.query().where(read.key, '=', key).as('one'))
    attempt: for (let tries = 0; tries < LARGE_ROW_TRIES; tries += 1) {
        reading(read.name)
        const about: Row | undefined = await one()
            .select((eb) => [
                family.fingerprint(columns.map((column) => eb.ref(column))).as('version'),
                ...columns.flatMap((column, n) => [
                    family.jsonBytes(eb.ref(column)).as(`bytes${n}`),
                    family.typeName(eb.ref(column)).as(`type${n}`),
                ]),
            ])
            .executeTakeFirst()
        if (!about) return null
        const same = () =>
            one().where((eb) => eb(family.fingerprint(columns.map((c) => eb.ref(c))), '=', about['version']))
        const row: Row = {}
        for (const [n, column] of columns.entries()) {
            if (Number(about[`bytes${n}`]) <= BYTES_PER_PAGE) {
                reading(read.name)
                const found: Row | undefined = await same().select(column).executeTakeFirst()
                if (!found) continue attempt
                row[column] = found[column]
                continue
            }
            const pieces: Buffer[] = []
            for (let from = 1; ; from += BYTES_PER_PIECE) {
                reading(read.name)
                const found: Row | undefined = await same()
                    .select((eb) => family.textBytes(eb.ref(column), from, BYTES_PER_PIECE).as('piece'))
                    .executeTakeFirst()
                if (!found) continue attempt
                const piece = Buffer.from(String(found['piece']), 'base64')
                pieces.push(piece)
                if (piece.length < BYTES_PER_PIECE) break
            }
            row[column] = family.fromText(String(about[`type${n}`]), Buffer.concat(pieces).toString('utf8'))
        }
        return row
    }
    throw new Error(`SSSB: a row of \`${read.name}\` changed each time it was read in pieces`)
}
