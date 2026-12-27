import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { performance } from 'node:perf_hooks'
import { REQUEST_TIMING_MARKER, type RequestTimingLine } from '../core/log-terms'
import { beginTimedCall, REQUEST_TIMING_HUB, type RequestTimingHub, type TimingBucket } from './request-timing-probe'

/**
 * The request-timing line (safeinsights/sssb#1237): one JSON line per request the server answers, saying where its time
 * went: the database, the identity provider, storage, other outbound calls, and the app's own code, and whether the
 * server was cold. Its fields are `RequestTimingLine`'s (`@sssb/kit/core/log-terms`). Opt-in: an app turns it on with
 * one line in its `src/instrumentation.ts`,
 *
 * ```ts
 * if (process.env.NEXT_RUNTIME === 'nodejs') (await import('@sssb/kit/observability/request-timing')).startRequestTiming()
 * ```
 *
 * inside `register()`. It runs on Node's own server only (never the edge runtime), and patches nothing:
 *
 * - A request starts on Node's `http.server.request.start` diagnostics channel, which enters an async context of its
 *   own for everything the request then runs, and ends when its response closes, which writes the line.
 * - The database is timed at SSSB's drivers (`./request-timing-probe.ts`): the Data API at its dialect's single call,
 *   `pg` around its pool's acquire and every query, begin and commit among them.
 * - Outbound HTTP is timed on the `http.client` and `undici` (fetch) channels, from the moment the request is created
 *   to the end of its response's body (a response with no body, at its headers), each call counted against the request
 *   current when it was created, whatever context its answer arrives in. A call that never ends that way (an upgrade,
 *   a CONNECT, a body nobody reads) is counted to the end of its request. Its bucket is read from the host: Clerk's for the identity provider, S3's for storage, the Data
 *   API's not at all (the dialect has timed it), anything else other.
 * - The route is the pattern Next matched (`/[locale]/dashboard`, `/api/items/[id]`), read from Next's own record of
 *   the request when it ends (docs/decisions/2026-12-27-request-timing-line.md says how, and what it costs to rely
 *   on). The path and the query string are never read into the line.
 *
 * Every listener catches its own errors: a throw in a diagnostics channel's subscriber would become an uncaught
 * exception, and timing must never take a request, or the server, down with it.
 */

export interface RequestTimingOptions {
    /** Where each line goes; `console.info` when omitted. */
    readonly write?: (line: string) => void
}

/** What Next keeps on each request it handles (next/dist/server/request-meta). */
const NEXT_REQUEST_META = Symbol.for('NextInternalRequestMeta')

/** The hub this module puts on `globalThis`: the probe's half, and how to take it down. */
interface StartedHub extends RequestTimingHub {
    readonly stop: () => void
}

const BUCKETS = ['db', 'dbDescribe', 'dbAcquire', 'idp', 'storage', 'other'] as const satisfies readonly TimingBucket[]
const DATABASE_BUCKETS: ReadonlySet<TimingBucket> = new Set(['db', 'dbDescribe', 'dbAcquire'])

/** Time in flight across a set of calls that may overlap: the union of their intervals. */
class Overlap {
    #inFlight = 0
    #since = 0
    total = 0

    open(now: number): void {
        if (this.#inFlight++ === 0) this.#since = now
    }

    close(now: number): void {
        if (--this.#inFlight === 0) this.total += now - this.#since
    }
}

class RequestRecord {
    ended = false
    readonly #start: number
    readonly #cold: boolean
    readonly #method: string
    readonly #sums = new Map<TimingBucket, { calls: number; ms: number }>(
        BUCKETS.map((bucket) => [bucket, { calls: 0, ms: 0 }] as const),
    )
    readonly #database = new Overlap()
    readonly #outside = new Overlap()
    readonly #open = new Set<{ readonly bucket: TimingBucket; readonly start: number }>()

    constructor(start: number, method: string, cold: boolean) {
        this.#start = start
        this.#method = method
        this.#cold = cold
    }

    begin(bucket: TimingBucket, now: number): () => void {
        const call = { bucket, start: now }
        this.#open.add(call)
        if (DATABASE_BUCKETS.has(bucket)) this.#database.open(now)
        this.#outside.open(now)
        return () => {
            // A call that ends after the line was written was counted up to the end of its request, or not at all.
            if (this.ended || !this.#open.delete(call)) return
            this.#close(call, performance.now())
        }
    }

    #close(call: { readonly bucket: TimingBucket; readonly start: number }, now: number): void {
        const sum = this.#sums.get(call.bucket)!
        sum.calls += 1
        sum.ms += now - call.start
        if (DATABASE_BUCKETS.has(call.bucket)) this.#database.close(now)
        this.#outside.close(now)
    }

    end(now: number, route: string | null, status: number, aborted: boolean): RequestTimingLine {
        this.ended = true
        for (const call of this.#open) this.#close(call, now)
        this.#open.clear()
        const sum = (bucket: TimingBucket) => this.#sums.get(bucket)!
        const totalMs = now - this.#start
        return {
            sssb: REQUEST_TIMING_MARKER,
            v: 1,
            route,
            method: this.#method,
            status,
            cold: this.#cold && route !== null,
            aborted,
            totalMs: tenths(totalMs),
            appMs: tenths(Math.max(0, totalMs - this.#outside.total)),
            dbCalls: sum('db').calls,
            dbMs: tenths(sum('db').ms),
            dbDescribeCalls: sum('dbDescribe').calls,
            dbDescribeMs: tenths(sum('dbDescribe').ms),
            dbAcquires: sum('dbAcquire').calls,
            dbAcquireMs: tenths(sum('dbAcquire').ms),
            dbWallMs: tenths(this.#database.total),
            idpCalls: sum('idp').calls,
            idpMs: tenths(sum('idp').ms),
            storageCalls: sum('storage').calls,
            storageMs: tenths(sum('storage').ms),
            otherCalls: sum('other').calls,
            otherMs: tenths(sum('other').ms),
        }
    }
}

function tenths(ms: number): number {
    return Math.round(ms * 10) / 10
}

/**
 * Starts the line, once per process: a second call does nothing. Call it from `register()` in the app's
 * `src/instrumentation.ts`, under `NEXT_RUNTIME === 'nodejs'`, so that it is listening before the first request.
 */
export function startRequestTiming(options: RequestTimingOptions = {}): void {
    const global = globalThis as { [REQUEST_TIMING_HUB]?: RequestTimingHub }
    if (global[REQUEST_TIMING_HUB] !== undefined) return
    const subscriptions: [string, (message: unknown, name: string | symbol) => void][] = []
    const guarded = (name: string, listener: (message: unknown) => void): void => {
        const subscriber = (message: unknown) => {
            try {
                listener(message)
            } catch {
                // A throw here would reach Node as an uncaught exception.
            }
        }
        subscribe(name, subscriber)
        subscriptions.push([name, subscriber])
    }

    const write = options.write ?? ((line: string) => console.info(line))
    const requests = new AsyncLocalStorage<RequestRecord>()
    // Cold: a request Next routed, started before any other routed request's response had closed. A request routed
    // nowhere (the proxy's redirect of `/`, which a load balancer's or the Lambda Web Adapter's readiness check gets) is
    // never cold, and warms nothing.
    let warm = false
    let stopped = false

    const current = (): RequestRecord | undefined => {
        const record = requests.getStore()
        return record !== undefined && !record.ended ? record : undefined
    }

    const hub: StartedHub = {
        begin(bucket) {
            return current()?.begin(bucket, performance.now())
        },
        stop() {
            stopped = true
            requests.disable()
            for (const [name, subscriber] of subscriptions) unsubscribe(name, subscriber)
            if (global[REQUEST_TIMING_HUB] === hub) delete global[REQUEST_TIMING_HUB]
        },
    }
    global[REQUEST_TIMING_HUB] = hub

    guarded('http.server.request.start', (message) => {
        const { request, response } = message as { request: IncomingMessage; response: ServerResponse }
        const record = new RequestRecord(performance.now(), String(request.method), !warm)
        response.once('close', () => {
            if (stopped) {
                record.ended = true
                return
            }
            try {
                const route = routePattern(request)
                if (route !== null) warm = true
                const line = record.end(performance.now(), route, response.statusCode, !response.writableFinished)
                const written: unknown = write(JSON.stringify(line))
                // A writer that answers a promise (of any realm or library) may reject it: never an unhandled rejection.
                if (typeof (written as { then?: unknown } | null | undefined)?.then === 'function') {
                    Promise.resolve(written).catch(() => undefined)
                }
            } catch {
                // A line that cannot be written is lost; the response is not.
            }
        })
        // The request's own context, entered before Node emits 'request': everything its handler runs inherits it.
        // Entered only once its end is listened for, so a context never holds a record that cannot end.
        requests.enterWith(record)
    })

    // Outbound HTTP: each call's end, keyed by its request object, from the moment it is created.
    const pending = new WeakMap<object, () => void>()
    const created = (request: object, host: string | undefined): void => {
        if (pending.has(request)) return
        const bucket = bucketOfHost(host)
        if (bucket === undefined) return
        const end = beginTimedCall(bucket)
        if (end !== undefined) pending.set(request, end)
    }
    const finished = (request: object): void => {
        const end = pending.get(request)
        if (end === undefined) return
        pending.delete(request)
        end()
    }

    // `created` fires in the caller's context, as the request is made (seen on Node 22.23 and 24.21); `start` only once
    // the request has a socket, which may be one another request freed. `start` stands in where `created` never fired.
    for (const name of ['http.client.request.created', 'http.client.request.start']) {
        guarded(name, (message) => {
            const { request } = message as { request: { host?: unknown } }
            created(request, typeof request.host === 'string' ? request.host : undefined)
        })
    }
    // `response.finish` fires once the response's headers are read: the call ends with its body, as a fetch's ends at
    // its trailers.
    guarded('http.client.response.finish', (message) => {
        const { request, response } = message as {
            request: { method?: unknown }
            response: Partial<IncomingMessage> | undefined
        }
        if (!pending.has(request)) return
        // A response with no body to read (HEAD, 204, 304, `content-length: 0`) may never emit 'end' unless its reader
        // resumes it, so its call ends at its headers.
        const bodiless =
            request.method === 'HEAD' ||
            response?.statusCode === 204 ||
            response?.statusCode === 304 ||
            response?.headers?.['content-length'] === '0'
        if (
            bodiless ||
            typeof response?.once !== 'function' ||
            response.readableEnded === true ||
            response.destroyed === true
        ) {
            finished(request)
            return
        }
        const done = () => {
            try {
                finished(request)
            } catch {
                // An emitter's listener that throws would reach the code that read the body.
            }
        }
        response.once('end', done)
        response.once('close', done)
    })
    guarded('http.client.request.error', (message) => finished((message as { request: object }).request))
    guarded('undici:request:create', (message) => {
        const { request } = message as { request: { origin?: unknown } }
        created(request, typeof request.origin === 'string' ? hostOfOrigin(request.origin) : undefined)
    })
    for (const name of ['undici:request:trailers', 'undici:request:error']) {
        guarded(name, (message) => finished((message as { request: object }).request))
    }
}

/**
 * Stops the line: no request is timed after it, and a request already under way writes no line. Starting it again
 * starts afresh: the next routed request is cold. For tests, and for an app that turns the line off without a restart.
 */
export function stopRequestTiming(): void {
    const hub = (globalThis as { [REQUEST_TIMING_HUB]?: RequestTimingHub })[REQUEST_TIMING_HUB]
    if (hub !== undefined && 'stop' in hub) (hub as StartedHub).stop()
}

/**
 * The route pattern Next matched for the request, from its own record of it, or `null` where it matched none. Only the
 * matched route's definition is read: the path and the query string never are.
 */
function routePattern(request: IncomingMessage): string | null {
    const meta = (request as unknown as { [NEXT_REQUEST_META]?: { match?: { definition?: { pathname?: unknown } } } })[
        NEXT_REQUEST_META
    ]
    const pathname = meta?.match?.definition?.pathname
    return typeof pathname === 'string' && pathname.startsWith('/') ? pathname : null
}

function hostOfOrigin(origin: string): string | undefined {
    try {
        return new URL(origin).hostname
    } catch {
        return undefined
    }
}

/**
 * Which bucket an outbound call to `host` is timed against: `undefined` for the Data API, whose calls the dialect has
 * timed already, and `other` for a host the line does not know. Read label by label, so no pattern backtracks.
 */
function bucketOfHost(host: string | undefined): TimingBucket | undefined {
    if (host === undefined) return 'other'
    const name = host.toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '')
    if (name === 'clerk.com' || name.endsWith('.clerk.com') || name.endsWith('.clerk.accounts.dev')) return 'idp'
    const AWS = '.amazonaws.com'
    if (!name.endsWith(AWS)) return 'other'
    const labels = name.slice(0, -AWS.length).split('.')
    // `rds-data.<region>`, or its FIPS endpoint: the Data API.
    if (labels.length === 2 && (labels[0] === 'rds-data' || labels[0] === 'rds-data-fips')) return undefined
    // `s3.<region>`, `<bucket>.s3.<region>`, `s3-<region>`, `<bucket>.s3-accelerate` and the like: S3.
    if (labels.some((label) => label === 's3' || label.startsWith('s3-'))) return 'storage'
    return 'other'
}
