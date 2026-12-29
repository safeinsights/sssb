import type { ExpressionBuilder, ExpressionWrapper } from 'kysely'

/**
 * A value bound with its type written beside it, `cast($1 as uuid)`, for the statements nearly every request sends (the
 * tenant and team lookups, the auth port's binding read), the two writes a session's first request waits for, and those
 * that ride in an app's own changes (the audit row, a job, a webhook event, a notice, a personal token's check). On the
 * RDS Data API the driver otherwise asks Postgres for a statement's parameter types the first time a server sends it, one
 * call more (safeinsights/sssb#1230); on `pg` and pglite it is the type Postgres would infer. The type must be the
 * column's own, or the comparison is another one, and a written value may be converted without a word:
 * ../adapters/real/kit-writes.contract.test.ts asks Postgres what each should be.
 *
 * `eb` is the expression builder Kysely hands the query's own callback, `where((eb) => …)`. This module takes Kysely's
 * types alone, and so must the lookups that use it: an abilities seam may import one, and the static demo bundles that
 * seam, so an import of Kysely's code here is some 38 KB in the demo (safeinsights/sssb#1315).
 */
export const textValue = <DB, TB extends keyof DB, V extends string | null>(
    eb: ExpressionBuilder<DB, TB>,
    value: V,
): ExpressionWrapper<DB, TB, V> => eb.cast<V>(eb.val(value), 'text')

export const uuidValue = <DB, TB extends keyof DB, V extends string | null>(
    eb: ExpressionBuilder<DB, TB>,
    value: V,
): ExpressionWrapper<DB, TB, V> => eb.cast<V>(eb.val(value), 'uuid')

export const instantValue = <DB, TB extends keyof DB, V extends Date | string | null>(
    eb: ExpressionBuilder<DB, TB>,
    value: V,
): ExpressionWrapper<DB, TB, V> => eb.cast<V>(eb.val(value), 'timestamptz')

export const integerValue = <DB, TB extends keyof DB>(
    eb: ExpressionBuilder<DB, TB>,
    value: number,
): ExpressionWrapper<DB, TB, number> => eb.cast<number>(eb.val(value), 'integer')

export const booleanValue = <DB, TB extends keyof DB>(
    eb: ExpressionBuilder<DB, TB>,
    value: boolean,
): ExpressionWrapper<DB, TB, boolean> => eb.cast<boolean>(eb.val(value), 'boolean')

/**
 * A value the driver itself writes as JSON text: an object, a number, or a string that is JSON text already; a null is
 * SQL's. Never an array, which the drivers write as a Postgres one: `family.json` (./family.ts) encodes a value of any shape.
 */
export const jsonTextValue = <DB, TB extends keyof DB, V>(
    eb: ExpressionBuilder<DB, TB>,
    value: V,
): ExpressionWrapper<DB, TB, V> => eb.cast<V>(eb.val(value), 'jsonb')
