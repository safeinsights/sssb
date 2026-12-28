/**
 * The warning lines of SSSB's server log that an operator alarms on, each named by the terms a matching line contains.
 * PURE TypeScript (ADR-0006, lint-enforced). The terms live in `./log-terms.json` (published as
 * `@sssb/kit/core/log-terms.json`), which `@sssb/cdk`'s `SssbApp` reads from the app's own kit to build its metric
 * filters and alarms: an alarm built from these never depends on SSSB's wording staying as it was. Each line's own test
 * asserts the line it logs matches its terms, so a rewording fails there, not silently in a deployment.
 *
 * - `erasureStuck`: an erasure that has failed past its stuck threshold, on every run while it stays stuck
 *   (`personal-data.ts`, `reportStuckErasure` and the run that has no time to report it).
 * - `personalDataOverdue`: personal-data requests due for a day or more, on every tick while any is
 *   (`personal-data-tick.ts`).
 * - `tickDatabaseUnavailable`: the cron route met the database unavailable and answered 503 (`scheduled-tick.ts`,
 *   `scheduledTickResponse`). A database waking from a pause says it once or twice; one down says it on every tick.
 * - `inboundOutcomeLost`: an inbound email whose handler ran and whose outcome was never recorded, filed `failed` for a
 *   person to decide (`inbound-email/intake.ts`, on `console.error`).
 *
 * Beside them, the RECORD lines ({@link RECORD_LINE_TERMS}): lines that say what the server did, for a metric filter or
 * a search, never an alarm. They live here, not in the JSON, so `SssbApp` builds no alarm from them.
 *
 * - `auditPurged`: the scheduled tick deleted audit rows older than the deployment's period (safeinsights/sssb#982,
 *   `server-lib/audit-retention.ts`), once per tick that deleted any, with its counts as `key=value` fields
 *   (`deleted`, `tenants`, `retentionDays`, `more`), on `console.info`.
 *
 * And the request-timing line ({@link RequestTimingLine}, safeinsights/sssb#1237): a JSON line per request, for an app
 * that turns it on, matched by {@link REQUEST_TIMING_FILTER_PATTERN}.
 */
import terms from './log-terms.json'

/** A warning line an operator alarms on. */
export type LogTermName = 'erasureStuck' | 'personalDataOverdue' | 'tickDatabaseUnavailable' | 'inboundOutcomeLost'

/** For each warning line, the terms every line of it contains, each a literal piece of its text. */
export const LOG_TERMS: Readonly<Record<LogTermName, readonly string[]>> = terms

/** A line that records what the server did, never an alarm (safeinsights/sssb#982). */
export type RecordLineName = 'auditPurged'

/** For each record line, the terms every line of it contains, each a literal piece of its text. */
export const RECORD_LINE_TERMS: Readonly<Record<RecordLineName, readonly string[]>> = {
    auditPurged: ['SSSB audit retention: purged'],
}

/** Any line named here, a warning line's or a record line's. */
function termsOf(name: LogTermName | RecordLineName): readonly string[] {
    return Object.hasOwn(RECORD_LINE_TERMS, name)
        ? RECORD_LINE_TERMS[name as RecordLineName]
        : LOG_TERMS[name as LogTermName]
}

/**
 * Whether `line` is one of `name`'s lines (a warning's or a record's): it contains every one of its terms, as CloudWatch
 * matches them.
 */
export function logLineMatches(name: LogTermName | RecordLineName, line: string): boolean {
    return termsOf(name).every((term) => line.includes(term))
}

/** A value of a record line's field: a count, a flag or a code, never free text. */
export type RecordLineValue = number | boolean

/**
 * A record line: its terms, then each field as `key=value`, in the order given (`SSSB audit retention: purged deleted=12
 * tenants=2 retentionDays=365 more=false`). Keys are letters only, and values numbers or flags, so the line splits on
 * spaces and `=` alone.
 */
export function recordLine(name: RecordLineName, fields: Readonly<Record<string, RecordLineValue>>): string {
    const parts = [...RECORD_LINE_TERMS[name]]
    for (const [key, value] of Object.entries(fields)) {
        if (!/^[A-Za-z]+$/.test(key))
            throw new Error(`a record line's field name is letters only (got ${JSON.stringify(key)})`)
        if (typeof value === 'number' && !Number.isFinite(value)) {
            throw new Error(`a record line's number is finite (${key})`)
        }
        parts.push(`${key}=${String(value)}`)
    }
    return parts.join(' ')
}

/**
 * The request-timing line (safeinsights/sssb#1237, `@sssb/kit/observability/request-timing`): one JSON object per
 * request the server answered, on one line, for an app that turns it on. It names the route by its PATTERN only
 * (`/[locale]/dashboard`, `/api/items/[id]`), never the path or the query string, and `null` where Next routed the
 * request to no page or handler (a redirect from the proxy, say). Times are milliseconds, to a tenth; each bucket is
 * the calls the request made and their summed time, a call counted against the request current when it STARTED:
 *
 * - `db*`: the database, timed at the driver. `dbCalls`/`dbMs` are the work (statements, begins, commits and
 *   rollbacks); `dbDescribeCalls`/`dbDescribeMs` the Data API's lookups of a statement's parameter types; `dbAcquires`/
 *   `dbAcquireMs` the waits for a pooled `pg` connection. `dbWallMs` is the time any of them was in flight, or the
 *   request waited for a describe another request was making, which is a call of that one's and in no count here. It is
 *   less than their sum when calls overlap, and may be more after such a wait.
 * - `idp*`: the identity provider (Clerk); `storage*`: S3 and CloudFront KeyValueStore's data API; `other*`: every other
 *   outbound HTTP call. The Data API's own HTTPS calls are the `db*` buckets', never `other*`'s.
 * - `totalMs`: from the request's arrival until its answer was handed over, `end()` called and the socket holding
 *   nothing of it. Not until the client has read it, and no time a server spends frozen afterwards.
 * - `rsc`: the request asked for a page's data (an RSC request: a click inside the app, a refresh or a prefetch), not
 *   its document. `prefetch`: an RSC request that Next's router marked as made ahead of a click. A click is `rsc` and
 *   not `prefetch`, a load of a page neither. What a `<Link prefetch={true}>` asks of a page's dynamic data carries no
 *   mark, so it reads as a click.
 * - `appMs`: `totalMs` less the time any of those calls was in flight.
 * - `cold`: a request Next routed that started before any other routed request had been answered: the first routed
 *   requests a fresh server process answers. A request routed nowhere is never cold, so a readiness check of `/`,
 *   which the proxy redirects, neither is nor ends the cold start. `aborted`: the connection closed before the response
 *   finished.
 *
 * A call still in flight when the line is written is counted up to then; one that starts after it is counted nowhere.
 * `v` changes when a field is removed or comes to mean something else; a new field leaves it as it is, so read the fields
 * by name.
 */
export interface RequestTimingLine {
    readonly sssb: typeof REQUEST_TIMING_MARKER
    readonly v: 1
    readonly route: string | null
    readonly method: string
    readonly rsc: boolean
    readonly prefetch: boolean
    readonly status: number
    readonly cold: boolean
    readonly aborted: boolean
    readonly totalMs: number
    readonly appMs: number
    readonly dbCalls: number
    readonly dbMs: number
    readonly dbDescribeCalls: number
    readonly dbDescribeMs: number
    readonly dbAcquires: number
    readonly dbAcquireMs: number
    readonly dbWallMs: number
    readonly idpCalls: number
    readonly idpMs: number
    readonly storageCalls: number
    readonly storageMs: number
    readonly otherCalls: number
    readonly otherMs: number
}

/** The value of every request-timing line's `sssb` field, which tells it from any other line. */
export const REQUEST_TIMING_MARKER = 'request-timing'

/** The request-timing line's fields, in the order the line writes them. */
export const REQUEST_TIMING_FIELDS = [
    'sssb',
    'v',
    'route',
    'method',
    'rsc',
    'prefetch',
    'status',
    'cold',
    'aborted',
    'totalMs',
    'appMs',
    'dbCalls',
    'dbMs',
    'dbDescribeCalls',
    'dbDescribeMs',
    'dbAcquires',
    'dbAcquireMs',
    'dbWallMs',
    'idpCalls',
    'idpMs',
    'storageCalls',
    'storageMs',
    'otherCalls',
    'otherMs',
] as const satisfies readonly (keyof RequestTimingLine)[]

/**
 * A CloudWatch Logs JSON filter pattern that matches the request-timing lines, for a metric filter or a Logs Insights
 * search: `{ $.sssb = "request-timing" }`. A metric's value is then a field, `$.totalMs` or `$.dbWallMs`.
 */
export const REQUEST_TIMING_FILTER_PATTERN = `{ $.sssb = "${REQUEST_TIMING_MARKER}" }`

/**
 * A CloudWatch Logs filter pattern that matches `name`'s lines: each term quoted, all of them required
 * (`"SSSB tick: database unavailable"`). For an app that builds its alarms itself (`SssbApp` builds its own from the
 * warning lines' terms), or a metric from a record line, from which `SssbApp` builds nothing.
 */
export function cloudWatchFilterPattern(name: LogTermName | RecordLineName): string {
    return termsOf(name)
        .map((term) => `"${term}"`)
        .join(' ')
}
