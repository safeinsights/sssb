/**
 * The most ids one statement names, sent as one array parameter (`family.idAmong`), so its text is as long for one id as
 * for all of them: about 400 KB of the request that `REQUEST_BYTES` bounds.
 */
export const IDS_PER_STATEMENT = 10_000

/**
 * The most bytes of values one statement holds, as a request carries them. AWS gives 4 MiB as the size of a request to
 * the RDS Data API, headers and JSON notation included (its `BatchExecuteStatement` reference; `ExecuteStatement`'s
 * names no size), so 3 MiB leaves the rest of the request one.
 */
export const REQUEST_BYTES = 3 * 1024 * 1024

/**
 * `rows`, in order, in lots that one multi-row insert can each hold on every transport. The RDS Data API is the
 * tightest: a statement's text is at most 65,536 characters (AWS's `ExecuteStatement` reference), and its driver
 * writes a cast for every parameter, so an insert of a few hundred rows fails there that `pg` and the simulated
 * database take. A caller runs every lot on the one transaction, so the rows still commit together or not at all.
 *
 * `most.rows` is the caller's, set from what a row of its table costs in text. `most.bytes` bounds the values too, by
 * `sizeOf`, where one row may hold a lot; a row larger than that gets a lot of its own.
 */
export function insertLots<T>(
    rows: readonly T[],
    most: { rows: number; bytes?: number },
    sizeOf: (row: T) => number = () => 0,
): T[][] {
    const lots: T[][] = []
    let bytes = 0
    for (const row of rows) {
        const size = sizeOf(row)
        const lot = lots.at(-1)
        if (!lot || lot.length >= most.rows || bytes + size > (most.bytes ?? Infinity)) {
            lots.push([row])
            bytes = size
        } else {
            lot.push(row)
            bytes += size
        }
    }
    return lots
}
