import type { KyselyPlugin, RootOperationNode, Transaction } from 'kysely'
import type { DB } from './schema'

/**
 * What read-only tenant work (`withTenant`'s `{ readOnly: true }`, ../ports/db) may send. A statement that opens as something
 * else is refused HERE, before anything is sent, so that every adapter refuses it in the same words. Without it an adapter with a transaction
 * would take a `SET LOCAL` or a savepoint, the RDS Data API's would not, and code that passed under `pnpm dev` would fail
 * only when deployed.
 *
 * It names the mistake; it is not the guard. The database is (`transaction_read_only`), which refuses a function that writes, a
 * `WITH` that inserts, a statement that opens with a comment, or one that reaches the driver already compiled
 * (`CompiledQuery`), which no plugin sees. Neither withstands a hostile text: `pg` runs every statement of one with no
 * parameters, so a `commit` in it ends the read-only transaction, and what follows writes as the login.
 */

/** Thrown for a statement that is not a read. Its `code` is the one Postgres gives a write in a read-only transaction. */
export class NotAReadError extends Error {
    readonly code = '25006'

    constructor(what: string) {
        super(`SSSB db: read-only tenant work ran ${what}: send it from a withTenant without { readOnly: true }`)
        this.name = 'NotAReadError'
    }
}

const READS: ReadonlySet<string> = new Set(['select', 'with', 'values', 'table', 'explain', 'show'])

/** The text a raw statement opens with; empty when it opens with something that has none. */
function openingText(node: RootOperationNode): string {
    if (node.kind !== 'RawNode') return ''
    const text = node.sqlFragments[0] ?? ''
    if (text.trim() !== '') return text
    // `sql`${first} …``: the statement opens with what is put in.
    const first = node.parameters[0]
    return first?.kind === 'RawNode' ? openingText(first as RootOperationNode) : ''
}

/** Thrown for a statement of a personal-data `lock` hook's that is not a read. */
class NotALockError extends Error {
    constructor(what: string) {
        super(
            `SSSB personal data: the \`lock\` hook ran ${what}: it may only read and lock rows (\`forNoKeyUpdate()\`)`,
        )
        this.name = 'NotALockError'
    }
}

/** Refuses what does not open as a read, with the error `refusal` makes of what it was. `backed`: the database refuses the rest. */
const readsPlugin = (refusal: (what: string) => Error, { backed }: { backed: boolean }): KyselyPlugin => ({
    transformQuery({ node }) {
        if (node.kind === 'SelectQueryNode') return node
        if (node.kind !== 'RawNode') throw refusal(`a ${node.kind.replace(/(?:Query)?Node$/, '')}`)
        const text = openingText(node)
        const keyword = /^[\s(]*([a-z]+)/i.exec(text)?.[1]?.toLowerCase()
        if (keyword !== undefined && !READS.has(keyword)) throw refusal(`\`${keyword.toUpperCase()}\``)
        if (!backed && keyword === undefined) throw refusal('a statement that opens with no keyword, a comment say')
        if (!backed && keyword === 'explain') throw refusal('`EXPLAIN`, which may run what it explains')
        // A `SET LOCAL` by another name: a policy that reads it would find it on one engine and not on another.
        if (/^[\s(]*select\s+(?:all\s+)?(?:pg_catalog\.)?set_config\s*\(/i.test(text)) {
            throw refusal(backed ? '`set_config`, which no later statement of it would see' : '`set_config`')
        }
        return node
    },
    transformResult: ({ result }) => Promise.resolve(result),
})

const readOnlyWork = readsPlugin((what) => new NotAReadError(what), { backed: true })
const lockHook = readsPlugin((what) => new NotALockError(what), { backed: false })

/** `trx`, refusing what is not a read. */
export const readsOnly = (trx: Transaction<DB>): Transaction<DB> => trx.withPlugin(readOnlyWork)

/**
 * `trx` for a personal-data `lock` hook (`PersonalDataLockContext`): refuses the same statements in words of its own. Its
 * transaction is not read-only, since Postgres refuses a row lock in one that is, so nothing stands behind this. So it
 * also refuses an `EXPLAIN` and a statement it cannot read the opening of. A write inside a `WITH`, a `set_config` that
 * does not open its statement, or an already compiled statement still runs.
 */
export const locksOnly = (trx: Transaction<DB>): Transaction<DB> => trx.withPlugin(lockHook)
