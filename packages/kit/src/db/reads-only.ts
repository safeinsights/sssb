import type { KyselyPlugin, RootOperationNode, Transaction } from 'kysely'
import type { DB } from './schema'

/**
 * What read-only tenant work (`withTenant`'s `{ readOnly: true }`, ../ports/db) may send. A statement that opens as something
 * else is refused HERE, before anything is sent, so that every adapter refuses it in the same words. Without it an adapter with a transaction
 * would take a `SET LOCAL` or a savepoint, the RDS Data API's would not, and code that passed under `pnpm dev` would fail
 * only when deployed.
 *
 * It names the mistake; it is not the guard. The database is, which refuses a write however it is made
 * (`transaction_read_only`): a function that writes, a `WITH` that inserts, a statement that opens with a comment, or one
 * that reaches the driver already compiled (`CompiledQuery`), which no plugin sees.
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

/** The keyword a raw statement opens with, where its text says so; undefined when it opens with anything else. */
function openingKeyword(node: RootOperationNode): string | undefined {
    if (node.kind !== 'RawNode') return undefined
    const text = node.sqlFragments[0] ?? ''
    if (text.trim() !== '') return /^[\s(]*([a-z]+)/i.exec(text)?.[1]?.toLowerCase()
    // `sql`${first} …``: the statement opens with what is put in.
    const first = node.parameters[0]
    return first?.kind === 'RawNode' ? openingKeyword(first as RootOperationNode) : undefined
}

const plugin: KyselyPlugin = {
    transformQuery({ node }) {
        if (node.kind === 'SelectQueryNode') return node
        if (node.kind !== 'RawNode') throw new NotAReadError(`a ${node.kind.replace(/(?:Query)?Node$/, '')}`)
        const keyword = openingKeyword(node)
        if (keyword !== undefined && !READS.has(keyword)) throw new NotAReadError(`\`${keyword.toUpperCase()}\``)
        // A `SET LOCAL` by another name: a policy that reads it would find it on one engine and not on another.
        if (/^\s*select\s+(?:pg_catalog\.)?set_config\s*\(/i.test(node.sqlFragments[0] ?? '')) {
            throw new NotAReadError('`set_config`, which no later statement of it would see')
        }
        return node
    },
    transformResult: ({ result }) => Promise.resolve(result),
}

/** `trx`, refusing what is not a read. */
export const readsOnly = (trx: Transaction<DB>): Transaction<DB> => trx.withPlugin(plugin)
