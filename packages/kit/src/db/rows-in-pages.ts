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
 * version of itself: each statement that reads part of a large one asks for the version the first saw, and the row is
 * read again from the start when it has another. A row that is no longer the query's when its page is read is left out,
 * and one written after the listing may be. Two pages may see two moments, as two tables' reads always did.
 */

// The rows are read by columns named at run time (an app's inventory), over an untyped view of the transaction.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Transaction<any>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rows = SelectQueryBuilder<any, any, any>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

export interface WholeRead {
    /** The table whose rows `query` answers with, one for one: what `reading` is told, and whose versions are compared. */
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

/** Told before each statement that reads rows, with the read's name: to say where a copy stopped, or to stop it by throwing. */
export type Reading = (name: string) => void

/**
 * The most columns read in parts: a statement that measures each takes up to 65,536 characters, the Data API's most,
 * somewhere past this many with the longest names. A read of more is one statement.
 */
const MOST_COLUMNS = 150
/** What an answer adds to each value: its kind, its quotes and a comma. */
const VALUE_BYTES = 24
/** How many chunks the listing cuts a page into: a page is filled with whole ones, to within one of them. */
const CHUNKS = 16
/** What an answer adds to a key it names, its place beside it included, and to each chunk. */
const NAME_BYTES = 20
const CHUNK_BYTES = 300
/** How often a row that keeps changing while it is read in pieces is started again. */
const LARGE_ROW_TRIES = 5

/**
 * Every row of `read`, in its order, in answers of at most `maxAnswerBytes`: but in one, whatever its size, where the read
 * has no key or more than `MOST_COLUMNS` columns.
 */
export async function readEveryRow(
    read: WholeRead,
    maxAnswerBytes: number | undefined,
    reading: Reading = () => undefined,
): Promise<Row[]> {
    const { name, query, columns, key, orderBy } = read
    if (maxAnswerBytes === undefined || key === null || columns.length > MOST_COLUMNS) {
        reading(name)
        return await orderBy.reduce((rows, column) => rows.orderBy(column), query()).execute()
    }
    // An eighth is left for what the answer adds that is not counted here.
    const fits = Math.floor((maxAnswerBytes * 7) / 8)
    reading(name)
    const all = await allThatFit(read, key, fits).execute()
    if (all[0]?.['sssb_fits'] === true) {
        return all.filter((row) => row['sssb_place'] !== null).map((row) => fromShort(columns, row))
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
        // An answer with no chunk names none because there are none (`listed`), never because one would not fit.
        if (count === Number(chunks[0]?.['ahead'] ?? 0)) break
        after = (chunks.at(-1)!['keys'] as string[]).at(-1)!
    }
    // Two listings may give one place to two rows, where rows came or went between them: they then stay as listed.
    return found.sort((a, b) => a.place - b.place).map(({ row }) => row)
}

const only = (columns: readonly string[], row: Row): Row =>
    Object.fromEntries(columns.map((column) => [column, row[column]]))

/** The columns by short names, `c0` on, so that a statement which names each several times stays short. */
const short = (columns: readonly string[]): string[] => columns.map((_, n) => `c${n}`)
const fromShort = (columns: readonly string[], row: Row): Row =>
    Object.fromEntries(columns.map((column, n) => [column, row[`c${n}`]]))

/** The query's rows, their columns by short names, each with its key, its place in the order and its bytes in an answer. */
function sized({ trx, query, columns, orderBy }: WholeRead, key: NonNullable<WholeRead['key']>): Rows {
    const fixed = VALUE_BYTES * (columns.length + 3) + 80
    const placed = query().select((eb) => [
        eb.ref(key.column).as('sssb_key'),
        eb.fn
            .agg('row_number')
            .over((o) => [...orderBy, key.column].reduce((over, column) => over.orderBy(column), o))
            .as('sssb_place'),
    ])
    const renamed = trx
        .selectFrom(placed.as('placed'))
        .select(['sssb_key', 'sssb_place'])
        .select((eb) => columns.map((column, n) => eb.ref(column).as(`c${n}`)))
    return trx
        .selectFrom(renamed.as('renamed'))
        .selectAll()
        .select((eb) =>
            short(columns)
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
        .select([...short(read.columns), 'sssb_place', 'sssb_fits'])
        .orderBy('sssb_place')
}

/**
 * The rows after the key `after`, in the key's order, as many as one answer can name but always the first, in chunks: each
 * with the text of its rows' `keys`, their `places` in the read's order and the `bytes` they take, and with how many rows
 * are `ahead` in all. A chunk of small rows takes about a `CHUNKS`th of `fits` bytes; a row that would not fit beside one
 * is `large`, a chunk by itself. One scan, whatever it finds: the rows are gathered before anything orders or cuts them.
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
                        eb.fn
                            .agg('row_number')
                            .over((o) => o.orderBy('sssb_key'))
                            .as('nth'),
                        // What naming it takes: its key, its place, and its share of what wraps a chunk, or all of it.
                        eb.fn
                            .sum(
                                eb(
                                    family.jsonBytes(eb.ref('sssb_key')),
                                    '+',
                                    eb(
                                        eb.fn<number>('least', [
                                            eb.fn<number>('div', [
                                                eb.ref('sssb_bytes'),
                                                eb.lit(Math.floor(chunk / CHUNK_BYTES)),
                                            ]),
                                            eb.lit(CHUNK_BYTES),
                                        ]),
                                        '+',
                                        eb.lit(NAME_BYTES),
                                    ),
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
                    // The first whatever it takes to name: an answer that names none says that there are none.
                    .where((eb) => eb.or([eb('named', '<=', eb.lit(fits)), eb('nth', '=', eb.lit(1))])),
            )
            .selectFrom('paged')
            .select((eb) => [
                family.gathered(family.keyText(eb.ref('sssb_key')), 'sssb_key').as('keys'),
                family.gathered(eb.ref('sssb_place'), 'sssb_key').as('places'),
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
 * a statement of its own, and one larger than an answer in pieces, all of one version of the row.
 */
async function readLargeRow(
    read: WholeRead,
    key: NonNullable<WholeRead['key']>,
    keyText: string,
    fits: number,
    reading: Reading,
): Promise<Row | null> {
    const { name, trx, query, columns } = read
    const one = () => {
        const found = query()
            .select(family.rowVersion(name).as('sssb_version'))
            .where(family.keyAmong(key.column, key.type, [keyText]))
        return trx
            .selectFrom(found.as('found'))
            .select('sssb_version')
            .select((eb) => columns.map((column, n) => eb.ref(column).as(`c${n}`)))
    }
    const small = Math.floor(fits / (columns.length + 1))
    // In base64 a piece is a third larger, and each line of it ends with an escaped newline.
    const piece = Math.floor(fits * 0.72)
    attempt: for (let tries = 0; tries < LARGE_ROW_TRIES; tries += 1) {
        reading(name)
        const measured = trx
            .selectFrom(one().as('one'))
            .selectAll()
            .select((eb) => columns.map((_, n) => family.jsonBytes(eb.ref(`c${n}`)).as(`b${n}`)))
        const first: Row | undefined = await trx
            .selectFrom(measured.as('measured'))
            .select('sssb_version')
            .select((eb) =>
                columns.flatMap((_, n) => [
                    eb.ref(`b${n}`).as(`b${n}`),
                    family.typeName(eb.ref(`c${n}`)).as(`t${n}`),
                    eb
                        .case()
                        .when(`b${n}`, '<=', eb.lit(small))
                        .then(eb.ref(`c${n}`))
                        .end()
                        .as(`c${n}`),
                ]),
            )
            .executeTakeFirst()
        if (!first) return null
        const same = () => trx.selectFrom(one().as('one')).where('sssb_version', '=', first['sssb_version'])
        const row = fromShort(columns, first)
        for (const [n, column] of columns.entries()) {
            const bytes = Number(first[`b${n}`])
            if (bytes <= small) continue
            if (bytes <= fits) {
                reading(name)
                const found: Row | undefined = await same().select(`c${n}`).executeTakeFirst()
                if (!found) continue attempt
                row[column] = found[`c${n}`]
                continue
            }
            const type = await family.baseType(trx, String(first[`t${n}`]))
            const pieces: Buffer[] = []
            for (let from = 1, length = Infinity; from <= length; from += piece) {
                reading(name)
                const found: Row | undefined = await same()
                    .select((eb) => [
                        family.pieceOf(eb.ref(`c${n}`), type, from, piece).as('piece'),
                        family.bytesOf(eb.ref(`c${n}`), type).as('length'),
                    ])
                    .executeTakeFirst()
                if (!found) continue attempt
                pieces.push(Buffer.from(String(found['piece']), 'base64'))
                length = Number(found['length'])
            }
            row[column] = family.fromBytes(type, Buffer.concat(pieces))
        }
        return row
    }
    throw new Error(`SSSB: a row of \`${name}\` changed each time it was read in pieces`)
}
