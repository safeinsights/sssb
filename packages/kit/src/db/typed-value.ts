import type { ExpressionBuilder, ExpressionWrapper } from 'kysely'

/**
 * A value bound with its type written beside it, `cast($1 as uuid)`, for the statements nearly every request sends (the
 * tenant and team lookups, the auth port's binding read) and the two writes a session's first request waits for. On the
 * RDS Data API the driver otherwise asks Postgres for a statement's parameter types the first time a server sends it, one
 * call more (safeinsights/sssb#1230); on `pg` and pglite it is the type Postgres would infer. The type must be the
 * column's own, or the comparison is another one.
 *
 * `eb` is the expression builder Kysely hands the query's own callback, `where((eb) => …)`. This module takes Kysely's
 * types alone, and so must the lookups that use it: an abilities seam may import one, and the static demo bundles that
 * seam, so an import of Kysely's code here is some 39 KB in the demo (safeinsights/sssb#1315).
 */
export const textValue = <DB, TB extends keyof DB>(
    eb: ExpressionBuilder<DB, TB>,
    value: string,
): ExpressionWrapper<DB, TB, string> => eb.cast<string>(eb.val(value), 'text')

export const uuidValue = <DB, TB extends keyof DB>(
    eb: ExpressionBuilder<DB, TB>,
    value: string,
): ExpressionWrapper<DB, TB, string> => eb.cast<string>(eb.val(value), 'uuid')
