# SSSB app guide: Jobs

Read this before adding or changing a job kind, its handler, its schedule, its retries or who its end notifies. It is one of the topics of SSSB's app guide, whose core (the `sssb-guide.md` your `CLAUDE.md` imports; `guide.md` in `@sssb/kit`) holds the rules every change keeps.

- A job handler never reads the seed (`@sssb/app-config/seed`), which a deployment does not have: it finds people with
  `ctx.auth.listMembers(org.slug)`, and a person's locale with `ctx.resolveLocale`, where the runner provides one.
- A job's context carries the `tenantId` and `orgId` (or `null`) and job ids: no org slug and no requester. Get the
  slug from the ids, never from a query of your own on `organizations` (the `org-id-sources` check fails one). To tell
  the person who asked, carry them in the job's payload (a run a schedule started has none: the sweep below):

    ```ts
    // import { orgIdentityForId } from '@sssb/kit/db/org-lookup'
    if (ctx.orgId === null) return {} // a job with no team has no one to tell
    const org = await orgIdentityForId(ctx.db, ctx.tenantId, ctx.orgId)
    const { requestedBy } = (payload ?? {}) as { requestedBy?: unknown } // `submitJob(..., { payload: { requestedBy: user.id } })`
    if (!org || typeof requestedBy !== 'string') return {}
    const members = await ctx.auth.listMembers(org.slug) // ctx.auth names the job's own tenant itself
    ```

- A nightly sweep over a team's records that tells its admins and staff is this handler (SSSB's reference app runs it:
  a ticket waiting on its customer for 30 days is closed):

    ```ts
    import { SCHEDULER_AUDIT_ACTOR } from '@sssb/kit/core/audit'
    import { zonedDayStart } from '@sssb/kit/core/time-zone'
    import { recordAuditEventsIn } from '@sssb/kit/db/audit'
    import { orgIdentityForId } from '@sssb/kit/db/org-lookup'
    import { orgTimeZone } from '@sssb/kit/db/org-time-zone'
    import type { JobHandler } from '@sssb/kit/ports/jobs'

    const IDLE_DAYS = 30
    const DAY_MS = 86_400_000
    const BATCH = 100
    const MAX_BATCHES = 20

    export const closeIdleTicketsHandler: JobHandler = async (_payload, ctx) => {
        const { db, tenantId, orgId } = ctx
        if (orgId === null) return {}

        // The team's day, YYYY-MM-DD: the world's clock, in the team's zone, else the deployment's, else UTC.
        const now = db.now?.() ?? new Date()
        // `ctx.app` is `never`, and this line a type error, until src/app-config/server.ts exports `appContext = { timeZone }`.
        const timeZone = (await orgTimeZone(db, tenantId, orgId)) ?? ctx.app?.timeZone ?? 'UTC'
        const today = new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now)
        // A `date` column compares with `today` as it is: .where('due_on', '<', today). A timestamptz compares with the
        // instant a day of the team's begins (null for a day the zone skipped).
        const lastIdleDay = new Date(Date.parse(today) - IDLE_DAYS * DAY_MS).toISOString().slice(0, 10)
        const idleBefore = zonedDayStart(lastIdleDay, timeZone)
        if (idleBefore === null) return {}

        // Who to tell, read before anything changes: if the identity provider does not answer, the run fails with the
        // tickets as they were, and the next one finds them. `ctx.auth` reads the job's own tenant, so the call names none.
        const org = await orgIdentityForId(db, tenantId, orgId)
        if (!org) return {}
        const members = await ctx.auth.listMembers(org.slug)

        // A batch a transaction, with its audit rows, and only so many a run: the rest is the next night's.
        let closed = 0
        try {
            for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
                const ids = await db.withTenant(tenantId, async (trx) => {
                    // Locked, so a ticket someone is changing meanwhile is judged as they leave it.
                    const idle = await trx
                        .selectFrom('tickets')
                        .select('id')
                        .where('org_id', '=', orgId)
                        .where('status', '=', 'pending')
                        .where('updated_at', '<', idleBefore)
                        .limit(BATCH)
                        .forUpdate()
                        .execute()
                    const found = idle.map((ticket) => ticket.id)
                    if (found.length === 0) return found
                    await trx
                        .updateTable('tickets')
                        // The clock `idleBefore` was read from. SQL's `now()` stays on real time, wherever the world's is.
                        .set({ status: 'resolved', updated_at: now.toISOString() })
                        .where('id', 'in', found)
                        .execute()
                    const rows = found.map((id) => ({
                        orgId,
                        actorUserId: SCHEDULER_AUDIT_ACTOR, // the schedule started it, not a person
                        action: 'ticket.updated' as const,
                        subjectType: 'Ticket' as const,
                        subjectId: id,
                    }))
                    await recordAuditEventsIn(db, trx, rows)
                    return found
                })
                if (ids.length === 0) break
                closed += ids.length
            }
        } finally {
            // Told what was closed even where a later batch failed, since the next run cannot count it. `admins` tells the
            // admins and the staff. For the admins alone, add `role: 'admin'`.
            if (closed > 0) {
                await ctx.notify?.admins({
                    members,
                    tenantId,
                    orgId,
                    kind: 'tickets.closed',
                    payload: { count: closed },
                })
            }
        }
        return {}
    }
    ```

    - **The day** is the team's: `orgTimeZone`, else the deployment's zone, which a handler reads through `ctx.app`
      (`export const appContext = { timeZone: params.ui.timeZone }` in `src/app-config/server.ts`), else UTC. The
      instant is `db.now?.() ?? new Date()`, which the Simulator's clock moves. Write the column the sweep compares from
      that clock too, in every write, the insert included: SQL's `now()`, and a column's default, stay on real time, so
      once the clock has moved past the idle window, a record touched just now already reads as idle. `Date.now()`'s day
      in UTC passes every gate, and for some hours of every day it is not the team's, wherever their clock is not UTC's.
    - **The actor** of a change a scheduled run makes is `SCHEDULER_AUDIT_ACTOR`: the audit list shows "The scheduler",
      filters by it and finds it in a search, and an erasure never touches it. A `system:` name of your own reads as
      "System" there and is in neither the filter nor the search. If the table also keeps who last changed a record, the
      sweep writes `SCHEDULER_AUDIT_ACTOR` there as well, and the page shows it as the schedule's: the sweep moves
      `updated_at`, so a page that pairs it with the last person's name says that person did what the schedule did. A kind a person starts records that person, from the
      payload, where the route that submits it wrote them from the session, over anything the request sent:
      `payload: { ...payload, requestedBy: user.id }`. A payload leaves the app: `listServiceJobs` hands it to a service
      caller, and the CodeBuild runner puts it in the build's environment as plain text. So it carries ids, never a
      name, an address or a secret.
    - **The change** and its audit rows commit together, a batch a transaction, the rows in one statement
      (`recordAuditEventsIn`), and nobody is told before they have. A webhook event for each record is queued there too,
      the batch's in one call: `await enqueueWebhookEventsIn(db, trx, found.map((id) => ({ orgId, kind, payload: { … } })))`
      (`@sssb/kit/db/webhooks`), whose statements do not grow with the batch until it makes more than 250 deliveries. The
      tick starts at most 100 deliveries, a tenant's endpoints in turn: 2,000 events to one endpoint take 20 ticks or
      more, and an event for another endpoint goes out beside them. Read whom to tell first, and tell them in a
      `finally`: a run that closed some records and then failed would otherwise tell nobody, and the next finds nothing
      left to count. Bound the run, which under the in-process runner shares the tick's time. What it leaves, or a night
      with no run, the next run finds, so select records by their state, never as "yesterday's".
    - **Its settings** go in `src/app-config/job-settings.ts`:

        ```ts
        export const teamSchedules: Partial<Record<AppJobKind, ScheduleSpec>> = {
            'close-idle-tickets': { type: 'daily', atUtcHour: 9, atUtcMinute: 0 },
        }
        export const jobNotify: Partial<Record<AppJobKind, JobNotify>> = { 'close-idle-tickets': 'failure' }
        ```

        `teamSchedules` runs it for every team, and `'failure'` keeps its end from sending the same people a second
        notice every night (both below). Its notification kind and copy are the app's own (the `notifications` topic).

    - **No route submits it.** A route that takes a job's kind from its request names the kinds a person may start, since
      registering a kind admits it to `isJobKind`.
    - **Its test** runs the handler with a `ctx` of its own: a `db` whose `now` is a fixed instant, on both sides of a
      team's midnight.

- A job handler tells people through `ctx.notify`, SSSB's `notifyMember` and `notifyAdmins` bound to the runner's
  deps: `await ctx.notify?.member({ members, tenantId: ctx.tenantId, orgId, recipientUserId, kind, payload })` (or
  `.admins`, without `recipientUserId`), `members` from `ctx.auth.listMembers(org.slug)`. `.admins`, like `notifyAdmins`,
  tells everyone who manages the team: its admins AND its staff. To tell the admins alone, pass it `role: 'admin'`. Never
  import
  `@sssb/kit/server-lib/notify` or `notify-deps` in a handler: the jobs seam that registers it is bundled into the
  static demo too, and those modules are the server's. SSSB's runners (simulated and `in-process`) always set
  `ctx.notify`, and it never throws: a notice it could not deliver answers `false` (or `0`). Under the `codebuild` runner
  your build harness builds the handler's context, so it sets `notify` itself, over `makeNotifyDeps()`
  (`@sssb/kit/server-lib/notify-deps`) with `notifyMember` and `notifyAdmins`, or the handler tells nobody. A test that
  calls a handler directly passes its own, or none.
- A job handler, like an inbound-email handler, invites no one: the identity provider invites only from a signed-in
  person's session, and a handler has none. `ctx.auth.createInvite` is refused (`ForbiddenError`) in every mode, and
  `sendOrgInvite` (`@sssb/kit/server-lib/invite`) called from a handler fails deployed, though under a multi tenancy it
  works in `pnpm dev`. Invite from a route the person calls, as the kit's `inviteToTeamPOST` (the teams-and-audit
  topic).
- A job handler reaches the app's own ports, or an outside tool's client, through `ctx.app`: what the server-only seam,
  `src/app-config/server.ts`, exports as `appContext`. Never import them in a handler, not even with `await import()`:
  the jobs seam that registers it is in the browser's graph too (a client component that imports
  `@sssb/kit/core/jobs` brings it in), so Next refuses the build, and the static demo inlines the whole server graph.
  SSSB's runners (simulated and `in-process`) set `ctx.app` whenever the seam exports one and loads (one that fails to
  load leaves it absent, with a warning in the server's log); under the `codebuild` runner your build harness sets it,
  from the seam's `appContext`, as it sets `notify`. A test that calls a handler directly passes its own `app`.
- The jobs seam's settings (`teamSchedules`, `jobNotify` and `jobRetry`, below, and `serviceManagedOrgSlugs`) are
  declared in `src/app-config/job-settings.ts`, which `src/app-config/jobs.ts` re-exports; an app without that file
  creates it and adds `export * from './job-settings'` to `jobs.ts`. It imports types and modules of plain values only,
  never a handler or a db module, and the static demo imports the settings from it, never from `jobs.ts`, which would
  bundle every handler.
- A recurring app job runs on a schedule that a deployment must have too, and a deployment has no seed. A kind every
  team runs is named in the seam's optional `teamSchedules` export, with its timing:
  `export const teamSchedules: Partial<Record<AppJobKind, ScheduleSpec>> = { 'sweep-items': { type: 'daily', atUtcHour: 2, atUtcMinute: 0 } }`,
  with `ScheduleSpec` from `@sssb/kit/core/schedules` (`interval` in minutes, `daily` or `weekly`, all UTC). The
  scheduled tick gives every team that has none of that kind its schedule, a team created later included, first due at
  the next slot after that tick, and the seeder does the same at boot. A kind a team opts into gets its schedule from
  `ensureTeamSchedule` (`@sssb/kit/db/schedules`), inside the `withTenant` of the route that turns it on, after it
  authorizes. A team's schedule is turned off by setting `enabled` to false, never by deleting it, which the tick would
  undo for a kind `teamSchedules` names. The seed's `jobSchedules` are for the simulated world only: the conformance
  suite's `job-schedules` check fails an app kind the seed alone schedules. If the static demo shows the kind, pass the
  same map as `useDemoWorld`'s `teamSchedules`.
- A job kind's completion notifies its team's admins and staff, whoever runs it and whatever it ends as. A routine kind, one a
  schedule runs every hour, says otherwise in the seam's optional `jobNotify` export:
  `export const jobNotify: Partial<Record<AppJobKind, JobNotify>> = { 'sweep-items': 'failure' }`, with `JobNotify` from
  `@sssb/kit/core/jobs`. `'failure'` notifies only a failed job (one the in-process runner's sweep fails as lost included) and `'never'` nothing; a kind not
  named, and an app with no export, is `'always'`, and the framework's own kinds never notify. A refused run makes no
  `listMembers` call. If the static demo starts the kind, pass the same map as `useDemoWorld`'s `jobNotify`.
- A job kind is tried once unless the seam's optional `jobRetry` export lets it retry:
  `export const jobRetry: Partial<Record<AppJobKind, JobRetry>> = { 'sweep-items': { attempts: 3, delaysMs: [60_000, 600_000] } }`,
  with `JobRetry` from `@sssb/kit/core/jobs` (at most 10 attempts and delays of at most 30 days, or the entry is ignored
  and the kind runs once; with no `delaysMs`, the webhook deliveries' backoff).
  Each attempt is a job row of its own, queued until its delay has passed (a service caller's job list leaves it out
  until then), and the scheduled tick starts it, so the tick's period (five minutes by default) is the floor under every delay. A retried handler runs again over whatever
  the failed attempt left behind: a kind that retries must be idempotent, and keys its side effects on
  `ctx.firstJobId`, the same on every attempt (`ctx.attempt` says which one it is). Only the last attempt's outcome
  notifies, so `jobNotify`'s `'failure'` means a failure with no attempts left. A job whose run was lost (the
  in-process runner's invocation ended, or a CodeBuild build ended without posting its webhook) is failed by the
  runner's sweep on the scheduled tick, and retried like any failure. If the static demo starts the kind,
  pass the same map as `useDemoWorld`'s `jobRetry`.
- The static demo runs a job's status timeline and never its handler. To show what the job does, apply it to the demo's
  own rows in `useDemoWorld`'s `onJobCompleted`, called once for each job that ends completed, whoever started it:

    ```ts
    onJobCompleted: ({ kind, tenantSlug, orgSlug, at }, { logAudit, notifyAdminsOf, enqueueWebhook }) => {
        if (kind !== 'sweep-items' || orgSlug === null) return
        const late = items.filter((i) => i.tenantSlug === tenantSlug && i.orgSlug === orgSlug && isLate(i, at))
        if (late.length === 0) return
        setItems((prev) => prev.map((i) => (late.includes(i) ? { ...i, overdue: true } : i)))
        const by = { actorUserId: SCHEDULER_AUDIT_ACTOR, tenantSlug, orgSlug } // @sssb/kit/core/audit
        for (const item of late) logAudit('item.updated', 'Item', item.id, by)
        notifyAdminsOf(orgSlug, 'items.overdue', { count: late.length })
        // To the job's team's endpoints: `world.enqueueWebhook` would send to the team on screen.
        enqueueWebhook('items.overdue', { orgId: orgSlug, count: late.length })
    },
    ```

    `at` is the world's time, which the Simulator's clock moves; `requestedBy` is who started the job, or null for a
    schedule's, so a job a person started records them. Stamp the demo's own rows with that time too, wherever one is made
    or changed: `new Date(Date.now() + world.clock.offsetMs).toISOString()`. One stamped with the browser's time reads as
    idle as soon as the clock has been moved past the window. (`world.clock.worldNowIso` is for showing the clock: it stands
    still between two advances.) An advance over several of a schedule's slots makes one job,
    and one call. Each call reads the rows as the one before left them, and a reset or a preset's load drops those
    still to come. To test it, keep the rows and the `useDemoWorld` call in a hook of your own, render that, call
    `world.clock.advance(ms)` in an `act`, and read the rows after it.

- Under the in-process jobs runner (`ports.jobs` `'in-process'`), a job that a schedule spawns or a retry starts runs
  inside the scheduled tick, in the server's function, before the tick's later work. The tick's windows are set by the
  server's time limit, `params.server.timeoutSeconds` (30 by default; call it T): schedules start until T less 24
  seconds after the database answers, retries until T less 20, deliveries until T less 14 after the tick's start. A
  long job starves that work: it leaves the tick's job retries and webhook deliveries no time once it runs past their
  windows, and one that ends after about T less 10 seconds leaves the tick's personal-data work less than its windows
  (after about T less 9 it starts no copy of a person's data, after T less 8 no erasure), so they wait for a later tick,
  for as long as that recurs: where every tick that would run them also runs such a job, they are never carried out.
  Only a copy the tick reached with too little time left to make it leaves a warning in the server's log
  (`export.deadline`); one it never reached leaves none. One that reaches T is cut off, and a later tick's sweep fails
  it as lost once it has been running five minutes. Keep such a kind to a few seconds, or run the app's jobs on the
  CodeBuild runner (`'codebuild'`, cutover row `job-runner`). A raised limit (up to 180 seconds; `SssbApp` sets the
  function's timeout from it) moves every window but the sweep's later by as much, which a job shorter than the extra
  time leaves to the drains after it; a follow-up tick a few minutes after a long daily job's
  (`scheduledTick.extraSchedules`) runs what its tick had no time for.
- A route that submits a job for a person passes `requestedBy: user.id` to `submitJob` (`@sssb/kit/db/jobs`): when the
  team has no admin or staff to tell (a fixed org source, `params.auth`, has none), the job's end reaches the person who started
  it, and a job submitted without one reaches no one. Under a fixed org source SSSB's `Job` rule admits no one (its
  roles are `none` and `restricted`), so authorize such a submission on a subject of your own.
- Under `pnpm dev` a job runs to its end inside the request that submitted it, where the CodeBuild runner leaves it
  queued until its build reports. The `jobs-held` flag (the Simulator's Snapshots tab) leaves it queued for the Jobs
  tab's Run pending to step forward, and the simulated world has no sweep: nothing fails a job as lost, and the path
  that does, retries it as `jobRetry` allows and notifies on `jobNotify: 'failure'` cannot be walked in dev. Test it
  against the runner's own functions, as the kit's tests do. The table "Where simulated mode differs" (the
  simulator topic) lists the rest.
