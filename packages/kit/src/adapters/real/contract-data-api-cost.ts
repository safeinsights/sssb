import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { setImmediate as nextTurn, setTimeout as wait } from 'node:timers/promises'
import { BeginTransactionCommand, CommitTransactionCommand, ExecuteStatementCommand } from '@aws-sdk/client-rds-data'
import type { DbPort } from '../../ports/db'
import { EMULATED_ARNS } from './contract-data-api'
import type { ContractServer } from './contract-postgres'
import { createRealDataApiDb } from './db-data-api'
import type { RdsDataCommand } from './rds-data-dialect'
import { RdsDataEmulator } from './rds-data-emulator'

/**
 * TEST ONLY: what a piece of work costs in RDS Data API calls (safeinsights/sssb#1234). It runs the real driver over
 * ./rds-data-emulator.ts, counts every call it makes, and makes each take at least a fixed delay, so that what ran in
 * parallel and what ran one after the other can be told apart. `emulatedDataApi` (`@sssb/kit/testing/contract`) hands
 * it to an app's contract tests; the kit's own budgets are ./data-api-budget.contract.test.ts.
 */

/**
 * What a call was for. `begin`, `commit` and `rollback` are a transaction's; `scope` is `withTenant`'s one statement;
 * `describe` is every call the driver makes to learn a statement's parameter types, a transaction opened only for that
 * included; `work` is the rest, the statements the code asked for.
 */
export type DataApiCallKind = 'begin' | 'commit' | 'rollback' | 'scope' | 'describe' | 'work'

/** What the work cost. Equal costs compare equal, so a test can assert the whole object. */
export interface DataApiCost {
    /** Every call to the Data API: each one an HTTPS request on AWS. */
    readonly calls: number
    /** The most calls in flight at once. */
    readonly mostOpen: number
    /**
     * The longest run of calls that each started only after the one before it had ended: what a person waits for, in
     * calls. Reads run in parallel add to `calls` and not to this.
     */
    readonly chain: number
    readonly byKind: Readonly<Record<DataApiCallKind, number>>
}

export interface MeasuredWork<T> {
    /** What the work returned. */
    readonly result: T
    readonly cost: DataApiCost
    /** Each call in the order it was sent, `<kind>: <sql>`: what to print when a cost is not the one expected. */
    readonly statements: readonly string[]
}

export interface CountedDataApi {
    /** The driver in use now: replaced by a cold measure. */
    port(): DbPort
    measure<T>(work: () => Promise<T>, options?: { cold?: boolean }): Promise<MeasuredWork<T>>
    close(): Promise<void>
}

/** Room for the parallel transactions of one measure, each of which holds a connection; Postgres allows 100. */
const CONNECTIONS = 20

interface Call {
    readonly command: RdsDataCommand
    /** The transaction it ran in; a begin's own, once it is answered. */
    transactionId: string | undefined
    /** Its place in the longest chain of calls that ends with it. */
    readonly depth: number
}

/** One measure's calls, as they start and end. */
class Tally {
    readonly calls: Call[] = []
    readonly open = new Set<Promise<unknown>>()
    mostOpen = 0
    #deepestEnded = 0

    start(command: RdsDataCommand): Call {
        const transactionId = 'transactionId' in command.input ? command.input.transactionId : undefined
        const call = { command, transactionId, depth: this.#deepestEnded + 1 }
        this.calls.push(call)
        return call
    }
    end(call: Call): void {
        this.#deepestEnded = Math.max(this.#deepestEnded, call.depth)
    }
}

/** Every statement of the driver's describe names what it makes for it `sssb_describe…`. */
const isDescribe = (call: Call): boolean => sqlOf(call).includes('sssb_describe')
const sqlOf = (call: Call): string =>
    call.command instanceof ExecuteStatementCommand ? (call.command.input.sql ?? '') : ''

/** A statement to print: of a one-call tenant read (migration 0048), the statement it was sent to read. */
const readOf = (call: Call): string => {
    const text = sqlOf(call)
    if (!text.includes('public.sssb_tenant_read(') || !(call.command instanceof ExecuteStatementCommand)) return text
    return call.command.input.parameters?.[1]?.value?.stringValue ?? text
}

/** `withTenant`'s statement (../../db/with-tenant.ts): the only one the kit's request path sends that sets the role. */
const isScope = (call: Call): boolean => /^\s*select set_config\('role', 'app_user', true\)/i.test(sqlOf(call))

function kindsOf(calls: readonly Call[]): DataApiCallKind[] {
    const statements = calls.filter((call) => call.command instanceof ExecuteStatementCommand)
    // Only the three-call describe opens a transaction of its own.
    const describing = new Set(
        statements.filter((call) => sqlOf(call).startsWith('PREPARE sssb_describe_')).map((call) => call.transactionId),
    )
    // A transaction that ran anything but a describe was not opened for one.
    for (const call of statements) if (!isDescribe(call)) describing.delete(call.transactionId)
    describing.delete(undefined)
    return calls.map((call) => {
        const { command } = call
        if (command instanceof ExecuteStatementCommand) {
            return isDescribe(call) ? 'describe' : isScope(call) ? 'scope' : 'work'
        }
        if (describing.has(call.transactionId)) return 'describe'
        if (command instanceof BeginTransactionCommand) return 'begin'
        return command instanceof CommitTransactionCommand ? 'commit' : 'rollback'
    })
}

function costOf(tally: Tally): { cost: DataApiCost; statements: string[] } {
    const kinds = kindsOf(tally.calls)
    const byKind = { begin: 0, commit: 0, rollback: 0, scope: 0, describe: 0, work: 0 }
    for (const kind of kinds) byKind[kind] += 1
    return {
        cost: {
            calls: tally.calls.length,
            mostOpen: tally.mostOpen,
            chain: Math.max(0, ...tally.calls.map((call) => call.depth)),
            byKind,
        },
        statements: tally.calls.map((call, i) => {
            const text = readOf(call).replace(/\s+/g, ' ').trim().slice(0, 160)
            return text === '' ? kinds[i]! : `${kinds[i]!}: ${text}`
        }),
    }
}

/**
 * The driver over the emulator, on `database` of `server`, which must be migrated. `delayMs` is the least time each
 * call of a measure takes, counted from when it is sent. The chain is read from which calls had ended when each one
 * started, so the delay has to be long beside what the work does between its calls: with none, a chain is only as good
 * as the machine's timing.
 */
export function countDataApi(server: ContractServer, database: string, delayMs: number): CountedDataApi {
    const emulator = new RdsDataEmulator(server.urlFor(database), { maxConnections: CONNECTIONS })
    // A call counts against the measure whose work made it, whenever it is made: one left to a timer counts nowhere else.
    const current = new AsyncLocalStorage<Tally>()
    let measuring = false

    const answer = async (command: RdsDataCommand, into: Tally): Promise<unknown> => {
        const call = into.start(command)
        const until = performance.now() + delayMs
        try {
            const answered = await emulator.send(command)
            if (command instanceof BeginTransactionCommand) {
                call.transactionId = (answered as { transactionId?: string }).transactionId
            }
            return answered
        } finally {
            const left = until - performance.now()
            if (left > 0) await wait(left)
            into.end(call)
        }
    }
    const send = (command: RdsDataCommand): Promise<unknown> => {
        const into = current.getStore()
        if (into === undefined) return emulator.send(command)
        const answered = answer(command, into)
        into.open.add(answered)
        into.mostOpen = Math.max(into.mostOpen, into.open.size)
        const closed = () => void into.open.delete(answered)
        answered.then(closed, closed)
        return answered
    }

    // What a driver learns of a database outlives it, for every driver on the same database and secret. So a cold one
    // is given a secret of its own, which the emulator ignores.
    const freshPort = () =>
        createRealDataApiDb({
            ...EMULATED_ARNS,
            secretArn: randomUUID(),
            database,
            client: { send },
        })
    let port = freshPort()

    return {
        port: () => port,
        async measure(work, options = {}) {
            if (measuring) throw new Error('emulatedDataApi: measure one piece of work at a time')
            // A new driver knows no statement's types, as a server that has just started does.
            if (options.cold === true) port = freshPort()
            const counting = new Tally()
            measuring = true
            try {
                const result = await current.run(counting, work)
                await quiet(counting)
                return { result, ...costOf(counting) }
            } finally {
                await quiet(counting)
                measuring = false
            }
        },
        close: () => emulator.close(),
    }
}

/** Waits for the calls the work left in flight, and for those that follow them, so none falls into the next measure. */
async function quiet(tally: Tally): Promise<void> {
    do {
        await Promise.allSettled([...tally.open])
        await nextTurn()
        await nextTurn()
    } while (tally.open.size > 0)
}
