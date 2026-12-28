---
'@sssb/kit': minor
---

### A per-request timing line, with the database timed at the driver

**Kind.** seam

**Action.** optional

**What changed.** A new published subpath, `@sssb/kit/observability/request-timing`, writes one JSON line per
request the server answers. The line gives the route's pattern (never its path or query string), the total, and the
calls and milliseconds spent on the database, the identity provider, storage and other outbound calls. It also gives
the app's own time and whether the server was cold. The database is timed at SSSB's drivers: at the Data API dialect's
single call, with parameter-type describes counted apart, and around the `pg` pool's acquire and every query. The line's
fields are `RequestTimingLine` in `@sssb/kit/core/log-terms`, with `REQUEST_TIMING_FIELDS` and
`REQUEST_TIMING_FILTER_PATTERN`. It is off unless an app turns it on.

**To adopt.** In `src/instrumentation.ts`, which the generated app does not have (create it):

```ts
export async function register(): Promise<void> {
    if (process.env.NEXT_RUNTIME === 'nodejs') {
        const { startRequestTiming } = await import('@sssb/kit/observability/request-timing')
        startRequestTiming()
    }
}
```

The guide's `vendors-and-environment` topic says what the line holds.

**Now deletable.** A request-timing line of your own: a listener on Node's `http.server`, `http.client` or `undici`
diagnostics channels, or a timer around `db.withTenant`. Move any metric filter or alarm that reads it to
`REQUEST_TIMING_FILTER_PATTERN` first.
