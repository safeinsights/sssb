import { expressionBuilder, type ExpressionWrapper } from 'kysely'

/**
 * A value bound with its type written beside it, `cast($1 as uuid)`, for the statements nearly every request sends (the
 * tenant and team lookups, the auth port's binding read) and the two writes a session's first request waits for. On the
 * RDS Data API the driver otherwise asks Postgres for a statement's parameter types the first time a server sends it, one
 * call more (safeinsights/sssb#1230); on `pg` and pglite it is the type Postgres would infer. The type must be the
 * column's own, or the comparison is another one.
 */
const eb = expressionBuilder<never, never>()

export const textValue = (value: string): ExpressionWrapper<never, never, string> =>
    eb.cast<string>(eb.val(value), 'text')

export const uuidValue = (value: string): ExpressionWrapper<never, never, string> =>
    eb.cast<string>(eb.val(value), 'uuid')
