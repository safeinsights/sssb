/**
 * The drivers' half of the request-timing line (safeinsights/sssb#1237, `./request-timing.ts`): what a database driver
 * calls around each call it makes, so the line can say how much of a request went to the database. It does nothing until
 * an app has started the line, and it never changes what the call does: a call is run exactly as it would be without it,
 * and anything that goes wrong in the timing is swallowed.
 *
 * The line's state lives on `globalThis` under a registered symbol, never in this module: Next bundles the app's
 * instrumentation hook apart from its routes, so the module that starts the line and the copy of this one a driver loads
 * can be two instances, and only the global is shared.
 */

/**
 * What a database call was: the work itself, a lookup of a statement's parameter types (the Data API's describe), the
 * wait for a pooled connection (`pg`), or the wait for a describe another request is making (`sharedDescribe`), which is
 * no call of this request's: its time is the database's and its count nobody's.
 */
export type DatabaseCallKind = 'statement' | 'describe' | 'acquire' | 'sharedDescribe'

/** What the line times a call against. */
export type TimingBucket = 'db' | 'dbDescribe' | 'dbAcquire' | 'dbShared' | 'idp' | 'storage' | 'other'

/** The line's state, as a driver reaches it: one function that starts timing a call in the request current now. */
export interface RequestTimingHub {
    /**
     * Starts timing one call against the request whose async context is current at this moment, and answers the
     * function that ends it; or `undefined` when no request is current, or its line is already written.
     */
    readonly begin: (bucket: TimingBucket) => (() => void) | undefined
}

/** Where the started line keeps its hub. */
export const REQUEST_TIMING_HUB = Symbol.for('@sssb/kit/observability/request-timing')

const BUCKET_OF: Readonly<Record<DatabaseCallKind, TimingBucket>> = {
    statement: 'db',
    describe: 'dbDescribe',
    acquire: 'dbAcquire',
    sharedDescribe: 'dbShared',
}

function hub(): RequestTimingHub | undefined {
    return (globalThis as { [REQUEST_TIMING_HUB]?: RequestTimingHub })[REQUEST_TIMING_HUB]
}

/** Starts timing a call, or answers `undefined`; never throws. */
export function beginTimedCall(bucket: TimingBucket): (() => void) | undefined {
    const current = hub()
    if (current === undefined) return undefined
    try {
        const end = current.begin(bucket)
        if (end === undefined) return undefined
        return () => {
            try {
                end()
            } catch {
                // The timing must never fail the call it times.
            }
        }
    } catch {
        return undefined
    }
}

/**
 * Runs one database call, timed against the request current when it STARTS, whatever context its answer arrives in
 * (a pooled connection's socket keeps the context of the request that opened it). `run` is called once, at once, and
 * its promise is answered as it settles.
 */
export function measureDatabaseCall<T>(kind: DatabaseCallKind, run: () => Promise<T>): Promise<T> {
    const end = beginTimedCall(BUCKET_OF[kind])
    if (end === undefined) return run()
    let answer: Promise<T>
    try {
        answer = run()
    } catch (error) {
        end()
        throw error
    }
    return answer.then(
        (value) => {
            end()
            return value
        },
        (error: unknown) => {
            end()
            throw error
        },
    )
}
