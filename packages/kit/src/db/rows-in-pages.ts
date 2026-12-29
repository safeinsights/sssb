import type { SelectQueryBuilder, Transaction } from 'kysely'
import { type ExactKeyType, family } from './family'

/**
 * EVERY ROW OF A READ, HOWEVER MANY AND HOWEVER LARGE (safeinsights/sssb#1378): for what must be read complete, a
 * person's copy of their data above all. Internal.
 *
 * Where an answer has no limit (`DbPort.maxAnswerBytes` absent: `pg` and the simulated database) it is the query
 * itself, one statement. The RDS Data API answers with at most 1 MiB. There the query is sent once in a form that
 * answers with the rows only where they fit. Where they do not, one scan lists the rows' keys, order and sizes, the rows
 * are read by those keys in pages that fit, and a row too large for one answer is read in pieces.
 *
 * WHAT IS READ THEN, in one transaction at READ COMMITTED, where each statement sees what has been committed by then: a
 * row is listed once, so none is read twice, and every row that is the query's throughout is read. Each row is one
 * version of itself: a row read in pieces is read again from the start when a digest of it at the end is not what it was
 * at the start. A row that is no longer the query's when its page is read is left out, and one written after the listing
 * may be. Two pages may see two moments, as two tables' reads always did.
 */

// The rows are read by columns named at run time (an app's inventory), over an untyped view of the transaction.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Transaction<any>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rows = SelectQueryBuilder<any, any, any>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

export interface WholeRead {
    /** What the read is of, for `reading`: the table's name. */
    name: string
    /** The transaction the read is made in. */
    trx: Loose
    /** The query on it, selecting every one of `columns` by that name, neither ordered nor limited. */
    query: () => Rows
    /** The names of what `query` selects, each once, a plain identifier. */
    columns: readonly string[]
    /**
     * The column that names a row, qualified, and its type: unique among the query's rows, never null and never changed.
     * Null where the table has none (`family.exactKeys`): the read is then one statement, whatever its size.
     */
    key: { column: string; type: ExactKeyType } | null
    /** The columns to order the rows by, qualified, ties in the key's order. None: in no order of the query's own. */
    orderBy: readonly string[]
}

/** Told before each statement of a read, with the read's name: to say where a copy stopped, or to stop it by throwing. */
export type Reading = (name: string) => void

/** What an answer adds to each value: its kind, its quotes and a comma. */
const VALUE_BYTES = 24
/** How many chunks the listing cuts a page into: a page is filled with whole ones, to within one of them. */
const CHUNKS = 16
/** How often a row that keeps changing while it is read in pieces is started again. */
const LARGE_ROW_TRIES = 5

/** Every row of `read`, in its order, in answers of at most `maxAnswerBytes`. */
export async function readEveryRow(
    read: WholeRead,
    maxAnswerBytes: number | undefined,
    reading: Reading = () => undefined,
): Promise<Row[]> {
    const { name, query, columns, key, orderBy } = read
    if (maxAnswerBytes === undefined || key === null) {
        reading(name)
        return await orderBy.reduce((rows, column) => rows.orderBy(column), query()).execute()
    }
    // An eighth is left for what the answer adds that is not counted here.
    const fits = Math.floor((maxAnswerBytes * 7) / 8)
    reading(name)
    const all = await allThatFit(read, key, fits).execute()
    if (all[0]?.['sssb_fits'] === true) {
        return all.filter((row) => row['sssb_place'] !== null).map((row) => only(columns, row))
    }

    const found: { place: number; row: Row }[] = []
    const readPage = async (page: ReadonlyMap<string, number>) => {
        if (page.size === 0) return
        reading(name)
        const rows: Row[] = await query()
            .select((eb) => family.keyText(eb.ref(key.column)).as('sssb_key'))
            .where(family.keyAmong(key.column, key.type, [...page.keys()]))
            .execute()
        for (const row of rows) found.push({ place: page.get(row['sssb_key'])!, row: only(columns, row) })
    }
    for (let after: string | null = null; ;) {
        reading(name)
        const chunks: Row[] = await listed(read, key, fits, after).execute()
        let count = 0
        let page = new Map<string, number>()
        let bytes = 0
        for (const chunk of chunks) {
            const keys = chunk['keys'] as string[]
            const places = (chunk['places'] as (string | number)[]).map(Number)
            count += keys.length
            if (chunk['large'] === true) {
                const row = await readLargeRow(read, key, keys[0]!, fits, reading)
                if (row) found.push({ place: places[0]!, row })
                continue
            }
            if (bytes + Number(chunk['bytes']) > fits) {
                await readPage(page)
                page = new Map()
                bytes = 0
            }
            keys.forEach((one, n) => page.set(one, places[n]!))
            bytes += Number(chunk['bytes'])
        }
        await readPage(page)
        if (count === Number(chunks[0]?.['ahead'] ?? 0)) break
        after = String(chunks.at(-1)!['last'])
    }
    // Two listings may give one place to two rows, where rows came or went between them: they then stay as listed.
    return found.sort((a, b) => a.place - b.place).map(({ row }) => row)
}

const only = (columns: readonly string[], row: Row): Row =>
    Object.fromEntries(columns.map((column) => [column, row[column]]))

/** The query's rows, each with its key, its place in the order and the bytes it takes in an answer. */
function sized({ trx, query, columns, orderBy }: WholeRead, key: NonNullable<WholeRead['key']>): Rows {
    const fixed = VALUE_BYTES * (columns.length + 3) + 80
    const placed = query().select((eb) => [
        eb.ref(key.column).as('sssb_key'),
        eb.fn
            .agg('row_number')
            .over((o) => [...orderBy, key.column].reduce((over, column) => over.orderBy(column), o))
            .as('sssb_place'),
    ])
    return trx
        .selectFrom(placed.as('placed'))
        .select([...columns, 'sssb_key', 'sssb_place'])
        .select((eb) =>
            columns
                .reduce(
                    (sum, column) => eb(sum, '+', family.jsonBytes(eb.ref(column))),
                    eb(eb.lit(fixed), '+', family.jsonBytes(eb.ref('sssb_key'))),
                )
                .as('sssb_bytes'),
        )
}

/** Every row in one answer, `sssb_fits`, where they take at most `fits` bytes; else one row that says they do not. */
function allThatFit(read: WholeRead, key: NonNullable<WholeRead['key']>, fits: number): Rows {
    return read.trx
        .with(
            (cte) => cte('mine').materialized(),
            () => sized(read, key),
        )
        .with('whole', (db) =>
            db
                .selectFrom('mine')
                .select((eb) =>
                    eb(eb.fn.coalesce(eb.fn.sum('sssb_bytes'), eb.lit(0)), '<=', eb.lit(fits)).as('sssb_fits'),
                ),
        )
        .selectFrom('whole')
        .leftJoin('mine', (join) => join.on('sssb_fits', '=', true))
        .select([...read.columns, 'sssb_place', 'sssb_fits'])
        .orderBy('sssb_place')
}

/**
 * The rows after the key `after`, in the key's order, as many as one answer can name, in chunks: each with the text of
 * its rows' `keys`, their `places` in the read's order, the `bytes` they take and its `last` key, and with how many rows
 * are `ahead` in all. A chunk of small rows takes about a `CHUNKS`th of `fits` bytes; a row that would not fit beside
 * one is `large`, a chunk by itself. One scan, whatever it finds: the rows are gathered before anything orders or cuts them.
 */
function listed(read: WholeRead, key: NonNullable<WholeRead['key']>, fits: number, after: string | null): Rows {
    const chunk = Math.floor(fits / CHUNKS)
    return (
        read.trx
            .with(
                (cte) => cte('mine').materialized(),
                () =>
                    read.trx
                        .selectFrom(sized(read, key).as('sized'))
                        .select(['sssb_key', 'sssb_place', 'sssb_bytes'])
                        .select((eb) => eb('sssb_bytes', '>', eb.lit(fits - chunk)).as('large')),
            )
            .with('ahead', (db) =>
                db
                    .selectFrom('mine')
                    .selectAll()
                    .select((eb) => [
                        eb.fn.countAll().over().as('ahead'),
                        // What naming it takes: its key, its place, and what wraps a chunk where it is one by itself.
                        eb.fn
                            .sum(
                                eb(
                                    family.jsonBytes(eb.ref('sssb_key')),
                                    '+',
                                    eb.case().when('large', '=', true).then(eb.lit(300)).else(eb.lit(20)).end(),
                                ),
                            )
                            .over((o) => o.orderBy('sssb_key'))
                            .as('named'),
                        // The bytes of the small rows up to and with it.
                        eb.fn
                            .sum(eb.case().when('large', '=', true).then(eb.lit(0)).else(eb.ref('sssb_bytes')).end())
                            .over((o) => o.orderBy('sssb_key'))
                            .as('shared'),
                    ])
                    .$if(after !== null, (qb) => qb.where(family.keyAfter('sssb_key', key.type, after!))),
            )
            .with('paged', (db) =>
                db
                    .selectFrom('ahead')
                    .selectAll()
                    .select((eb) =>
                        eb
                            .case()
                            .when('large', '=', true)
                            .then(eb(eb.lit(-1), '*', eb.ref('sssb_place')))
                            .else(eb.fn('div', [eb('shared', '-', eb.ref('sssb_bytes')), eb.lit(chunk)]))
                            .end()
                            .as('chunk'),
                    )
                    .where((eb) => eb('named', '<=', eb.lit(fits))),
            )
            .selectFrom('paged')
            .select((eb) => [
                family.gathered(family.keyText(eb.ref('sssb_key')), 'sssb_key').as('keys'),
                family.gathered(eb.ref('sssb_place'), 'sssb_key').as('places'),
                family.lastOf(family.keyText(eb.ref('sssb_key')), 'sssb_key').as('last'),
                eb.fn.sum('sssb_bytes').as('bytes'),
                eb.fn.max('ahead').as('ahead'),
            ])
            .select('large')
            .groupBy(['chunk', 'large'])
            // The chunk with the last key comes last: the next listing goes on from it.
            .orderBy((eb) => eb.fn.max('named'))
    )
}

/**
 * The row of `read` that `keyText` names, null when it is gone: its small columns in the first statement, each larger one in
 * a statement of its own, and one larger than an answer in pieces. The last statement asks for the row's digest again.
 */
async function readLargeRow(
    read: WholeRead,
    key: NonNullable<WholeRead['key']>,
    keyText: string,
    fits: number,
    reading: Reading,
): Promise<Row | null> {
    const { name, trx, query, columns } = read
    const one = () =>
        trx.selectFrom(
            query()
                .where(family.keyAmong(key.column, key.type, [keyText]))
                .as('one'),
        )
    const small = Math.floor(fits / (columns.length + 1))
    // In base64 a piece is a third larger, and each line of it ends with an escaped newline.
    const piece = Math.floor(fits * 0.72)
    attempt: for (let tries = 0; tries < LARGE_ROW_TRIES; tries += 1) {
        reading(name)
        const first: Row | undefined = await one()
            .select((eb) => [
                family.digest(columns.map((column) => eb.ref(column))).as('digest'),
                ...columns.flatMap((column, n) => [
                    family.jsonBytes(eb.ref(column)).as(`b${n}`),
                    family.typeName(eb.ref(column)).as(`t${n}`),
                    eb
                        .case()
                        .when(family.jsonBytes(eb.ref(column)), '<=', eb.lit(small))
                        .then(eb.ref(column))
                        .end()
                        .as(`v${n}`),
                ]),
            ])
            .executeTakeFirst()
        if (!first) return null
        const row: Row = Object.fromEntries(columns.map((column, n) => [column, first[`v${n}`]]))
        const larger = columns.map((column, n) => ({ column, n })).filter(({ n }) => Number(first[`b${n}`]) > small)
        let digest: unknown = larger.length === 0 ? first['digest'] : null
        for (const { column, n } of larger) {
            const last = n === larger.at(-1)!.n
            if (Number(first[`b${n}`]) <= fits) {
                reading(name)
                const value: Row | undefined = await one()
                    .select(column)
                    .$if(last, (qb) =>
                        qb.select((eb) => family.digest(columns.map((c) => eb.ref(c))).as('sssb_digest')),
                    )
                    .executeTakeFirst()
                if (!value) continue attempt
                row[column] = value[column]
                digest = value['sssb_digest']
                continue
            }
            const type = String(first[`t${n}`])
            const parts: Buffer[] = []
            for (let from = 1, bytes = Infinity; from <= bytes; from += piece) {
                reading(name)
                const part: Row | undefined = await one()
                    .select((eb) => [
                        family.pieceOf(eb.ref(column), type, from, piece).as('piece'),
                        family.bytesOf(eb.ref(column), type).as('bytes'),
                    ])
                    // Only with the last piece: it is a digest of the whole row.
                    .$if(last, (qb) =>
                        qb.select((eb) =>
                            eb
                                .case()
                                .when(family.bytesOf(eb.ref(column), type), '<', eb.lit(from + piece))
                                .then(family.digest(columns.map((c) => eb.ref(c))))
                                .end()
                                .as('digest'),
                        ),
                    )
                    .executeTakeFirst()
                if (!part || part['piece'] === null) continue attempt
                parts.push(Buffer.from(String(part['piece']), 'base64'))
                bytes = Number(part['bytes'])
                digest = part['digest']
            }
            row[column] = family.fromBytes(type, Buffer.concat(parts))
        }
        if (digest === first['digest']) return row
    }
    throw new Error(`SSSB: a row of \`${name}\` changed each time it was read in pieces`)
}
