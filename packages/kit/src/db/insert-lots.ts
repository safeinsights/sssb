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
