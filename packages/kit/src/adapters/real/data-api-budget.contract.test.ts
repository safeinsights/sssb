import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, test } from 'vitest'
import {
    listAgreementsForTenant,
    listUserAcceptanceRecords,
    readAcceptancesForUser,
    readAgreement,
} from '../../db/agreements'
import { AUDIT_DETAIL_MAX_BYTES, recordAuditEvent, recordAuditEventIn, recordAuditEventsIn } from '../../db/audit'
import { auditActorActsIn, listAuditActorIds } from '../../db/audit-list'
import { auditListScope } from '../../db/audit-list-scope'
import { jobKindAndOrg, listJobs, listServiceJobs, recordJobStatus, submitJob } from '../../db/jobs'
import { keysetPage } from '../../db/keyset'
import { getNotificationsForRecipient, insertNotification, readPrefRows } from '../../db/notifications'
import { orgTimeZone } from '../../db/org-time-zone'
import { readDirectory } from '../../db/people-directory'
import { listOpenPersonalDataRequests, listPersonalDataRequestsOfPerson } from '../../db/personal-data'
import { addReplayTargets, dropReplayTargets } from '../../db/personal-data-replay'
import {
    findAndTouchLivePersonalToken,
    findDeadPersonalToken,
    insertPersonalToken,
    listPersonalTokens,
} from '../../db/personal-tokens'
import { sessionOrgOf, sessionTenantOf } from '../../db/session-scope'
import { recordFailedSignIn } from '../../db/sign-ins'
import type { AuthUser } from '../../ports/auth'
import { emulatedDataApi, type DataApiCallKind, type DataApiCost } from '../../testing/contract'
import { orgRowsOf } from '../org-rows'
import { createEndpoint, enqueueWebhookEventIn, enqueueWebhookEventsIn, listEndpointsForOrg } from '../../db/webhooks'
import { signInDirectory } from '../people-directory'
import { sessionHash, signInAudit } from '../sign-in-audit'

/**
 * WHAT A REQUEST MAY COST ON THE RDS DATA API (safeinsights/sssb#1234): the calls of a handful of representative
 * requests, each on a server that has just started (cold) and on one that has answered it before (warm), asserted
 * exactly. A change that adds a call fails here, and names the request and the kind of call; one that saves a call
 * fails too, and lowers the budget in the same PR, so the saving stays.
 *
 * The requests are the kit's own functions in the order a route runs them, over the fixture's tables: the auth port's
 * binding read, the session's team from it, then the route's work. They are a session's under the provider's
 * organizations, but for the two that name a fixed org source, where the port reads no org row.
 */
const dataApi = emulatedDataApi({ database: 'sssb_data_api_budget' })
const { db } = dataApi

const team = { tenantId: '', orgId: '', tenantSlug: 'harbor', orgSlug: 'depot' }

beforeAll(async () => {
    const tenant = await db
        .getDb()
        .insertInto('tenants')
        .values({ slug: team.tenantSlug, name: 'Harbor' })
        .returning('id')
        .executeTakeFirstOrThrow()
    const org = await db
        .getDb()
        .insertInto('organizations')
        .values({ tenant_id: tenant.id, slug: team.orgSlug, name: 'Depot' })
        .returning('id')
        .executeTakeFirstOrThrow()
    Object.assign(team, { tenantId: tenant.id, orgId: org.id })
    await db.withTenant(tenant.id, (trx) => trx.insertInto('dockets').values([docket(), docket()]).execute())
    await submitted()
})

const docket = () => ({
    tenant_id: team.tenantId,
    org_id: team.orgId,
    label: 'a docket',
    body: 'text',
    created_by_user_id: 'user_ana',
})

const job = { kind: 'export-dockets', payload: { month: '2026-10' }, requestedBy: 'user_ana' }
const submitted = () => submitJob(db, { start: async () => undefined }, { ...team, ...job })

/** Why either recorder gave up, a write past its second included: they swallow every failure and log it. */
const failures: string[] = []

/**
 * A session's first request in a team, handed to the two recorders (safeinsights/sssb#1231) as the auth port hands it:
 * side by side (../configured-auth.test.ts holds the port to that), each writing in a transaction of its own. Both
 * remember nothing, as on a server that has not seen the session.
 * Returns the check that both rows are there, run outside the measure.
 */
async function firstSighting(source: 'provider' | 'fixed'): Promise<() => Promise<void>> {
    const userId = `user_${randomUUID()}`
    const session = randomUUID()
    const user = {
        id: userId,
        tenantSlug: team.tenantSlug,
        orgSlug: team.orgSlug,
        name: 'Ana',
        email: '',
        role: source === 'provider' ? 'admin' : 'restricted',
        session: { id: session },
    } as AuthUser
    failures.length = 0
    const fixed = source === 'fixed'
    const orgSource = fixed
        ? ({ kind: 'fixed', homeOrgSlug: team.orgSlug, role: 'restricted' } as const)
        : ({ kind: 'provider' } as const)
    // Under the provider's organizations the port read the team's row; under a fixed source it read none.
    const org = fixed ? null : { tenantId: team.tenantId, orgId: team.orgId, providerOrgId: null }
    const options = { rule: () => true, log: (message: string) => void failures.push(message) }
    await Promise.all([
        signInDirectory(db, { orgSource, ...options }).seen!({ user, org }),
        signInAudit(db, { fixed, ...options }).seen({ user, org }),
    ])
    return async () => {
        const directory = await db
            .getDb()
            .selectFrom('people_directory')
            .select('user_id')
            .where('user_id', '=', userId)
            .execute()
        const trail = await db
            .getDb()
            .selectFrom('audit_events')
            .select(['action', 'detail'])
            .where('actor_user_id', '=', userId)
            .execute()
        expect(failures).toEqual([])
        expect(directory).toHaveLength(1)
        expect(trail).toMatchObject([{ action: 'sign-in.succeeded', detail: { session: sessionHash(session) } }])
    }
}

/** What `auth.requireUser()` does in the database: reads the session's team row, checks it, and keeps it for the user. */
async function signedIn(): Promise<AuthUser> {
    const user = { id: 'user_ana', tenantSlug: team.tenantSlug, orgSlug: team.orgSlug } as AuthUser
    const rows = orgRowsOf(db)
    const [row] = await rows.bindings([user.orgSlug], user.tenantSlug)
    rows.accepted?.(user, row!)
    return user
}

/** The same under a fixed org source, where the port reads no org row, so none is kept. */
const signedInUnderFixedSource = () =>
    ({ id: 'user_ana', tenantSlug: team.tenantSlug, orgSlug: team.orgSlug }) as AuthUser

/** The activity list's scope, as its authorization mints it for the session's team. */
async function auditScope() {
    const org = (await sessionOrgOf(db, await signedIn()))!
    return auditListScope({
        ...{ tenantId: org.tenantId, orgId: org.id, orgSlug: team.orgSlug },
        actor: { userId: 'user_ana' } as never,
    })
}

async function list(user: AuthUser): Promise<void> {
    const org = (await sessionOrgOf(db, user))!
    const page = await keysetPage(db, { tenantId: org.tenantId, after: null, limit: 20 }, (trx) =>
        trx.selectFrom('dockets').select(['id', 'label', 'status', 'created_at']).where('org_id', '=', org.id),
    )
    expect(page.rows.length).toBeGreaterThan(0)
}

const requests: Record<string, () => Promise<unknown>> = {
    'a list': async () => list(await signedIn()),
    // The port reads no team row, so the route's own lookup is the first read: the tenant and the team in one.
    'a list under a fixed org source': () => list(signedInUnderFixedSource()),
    'a create': async () => {
        const org = (await sessionOrgOf(db, await signedIn()))!
        await db.withTenant(org.tenantId, async (trx) => {
            const made = await trx.insertInto('dockets').values(docket()).returning('id').executeTakeFirstOrThrow()
            await recordAuditEventIn(db, trx, {
                orgId: org.id,
                actorUserId: 'user_ana',
                credential: { kind: 'session', id: null },
                action: 'docket.created' as never,
                subjectType: 'Docket' as never,
                subjectId: made.id,
            })
        })
    },
    "the bell's feed": async () => {
        const tenantId = (await sessionTenantOf(db, await signedIn()))!
        await getNotificationsForRecipient(db, tenantId, 'user_ana')
    },
    // What a layout that asks for agreements reads before it shows any signed-in page.
    'the agreements gate': async () => {
        const tenantId = (await sessionTenantOf(db, await signedIn()))!
        await Promise.all([listAgreementsForTenant(db, tenantId), readAcceptancesForUser(db, tenantId, 'user_ana')])
    },
    // What accepting one reads before it writes.
    'the agreement a person accepts': async () => {
        const org = (await sessionOrgOf(db, await signedIn()))!
        await readAgreement(db, org.tenantId, randomUUID())
    },
    'the agreements a person accepted': async () => {
        const tenantId = (await sessionTenantOf(db, await signedIn()))!
        await listUserAcceptanceRecords(db, tenantId, 'user_ana')
    },
    'the notification preferences': async () => {
        const org = (await sessionOrgOf(db, await signedIn()))!
        await readPrefRows(db, org.tenantId, org.id, 'user_ana')
    },
    "the team's time zone": async () => {
        const org = (await sessionOrgOf(db, await signedIn()))!
        await orgTimeZone(db, org.tenantId, org.id)
    },
    'the names of people who left the team': async () => {
        const org = (await sessionOrgOf(db, await signedIn()))!
        await readDirectory(db, { tenantId: org.tenantId, orgId: org.id, providerOrgId: null }, ['user_ana', 'user_bo'])
    },
    'the actors the activity list offers': async () => {
        await listAuditActorIds(db, await auditScope())
    },
    'the activity list, filtered by an actor': async () => {
        await auditActorActsIn(db, await auditScope(), 'user_ana')
    },
    "the team page's webhook endpoints": async () => {
        const org = (await sessionOrgOf(db, await signedIn()))!
        await listEndpointsForOrg(db, org.tenantId, org.id)
    },
    "the profile's personal data": async () => {
        const tenantId = (await sessionTenantOf(db, await signedIn()))!
        await listPersonalDataRequestsOfPerson(db, tenantId, 'user_ana')
    },
    "the operators' personal data requests": async () => {
        const tenantId = (await sessionTenantOf(db, await signedIn()))!
        await listOpenPersonalDataRequests(db, tenantId)
    },
    "the profile's personal tokens": async () => {
        const tenantId = (await sessionTenantOf(db, await signedIn()))!
        await listPersonalTokens(db, tenantId, 'user_ana')
    },
    "a team's jobs, with their timelines": async () => {
        const org = (await sessionOrgOf(db, await signedIn()))!
        expect(await listJobs(db, org.tenantId, org.id)).not.toHaveLength(0)
    },
    // Neither write looks the team up again: the binding read's row names it.
    'a first sighting': async () => {
        await signedIn()
        return firstSighting('provider')
    },
    // No row is read with the session, so each write looks the team up for itself, with its tenant in one read.
    'a first sighting under a fixed org source': () => firstSighting('fixed'),
    'the list, four at once': () => Promise.all([0, 1, 2, 3].map(() => requests['a list']!())),
}

const cost = (chain: number, mostOpen: number, kinds: Partial<Record<DataApiCallKind, number>>): DataApiCost => {
    const byKind = { begin: 0, commit: 0, rollback: 0, scope: 0, describe: 0, work: 0, ...kinds }
    return { calls: Object.values(byKind).reduce((sum, n) => sum + n, 0), mostOpen, chain, byKind }
}

/** The team's read (the port's binding read, or the lookup's under a fixed org source), then one read-only read. */
const ONE_READ = { cold: cost(3, 1, { work: 2, describe: 1 }), warm: cost(2, 1, { work: 2 }) }

/**
 * The budgets. `work` is the statements the code asks for; `describe` is what the driver asks about them. Cold, that is
 * the driver's opening call (the binding read casts its parameters, so nothing is asked about it), then one for each new
 * statement in a transaction that does not cast every parameter: the scope does, and so do a first sighting's writes and
 * the kit's writes below. A read-only read asks nothing and opens no transaction.
 */
const BUDGETS: Record<string, { cold: DataApiCost; warm: DataApiCost }> = {
    'a list': ONE_READ,
    'a list under a fixed org source': ONE_READ,
    'a create': {
        // The opening call and the app's own insert: the audit row casts its values.
        cold: cost(8, 1, { begin: 1, scope: 1, commit: 1, work: 3, describe: 2 }),
        warm: cost(6, 1, { begin: 1, scope: 1, commit: 1, work: 3 }),
    },
    "the bell's feed": ONE_READ,
    'the agreements gate': {
        cold: cost(3, 2, { work: 3, describe: 1 }),
        warm: cost(2, 2, { work: 3 }),
    },
    'the agreement a person accepts': ONE_READ,
    'the agreements a person accepted': ONE_READ,
    'the notification preferences': ONE_READ,
    "the team's time zone": ONE_READ,
    'the names of people who left the team': ONE_READ,
    'the actors the activity list offers': ONE_READ,
    'the activity list, filtered by an actor': ONE_READ,
    "the team page's webhook endpoints": ONE_READ,
    "the profile's personal data": ONE_READ,
    "the operators' personal data requests": ONE_READ,
    "the profile's personal tokens": ONE_READ,
    // The jobs, then the timelines of those it found.
    "a team's jobs, with their timelines": {
        cold: cost(4, 1, { work: 3, describe: 1 }),
        warm: cost(3, 1, { work: 3 }),
    },
    'a first sighting': {
        cold: cost(6, 2, { begin: 2, scope: 2, commit: 2, work: 3, describe: 1 }),
        warm: cost(5, 2, { begin: 2, scope: 2, commit: 2, work: 3 }),
    },
    'a first sighting under a fixed org source': {
        cold: cost(6, 2, { begin: 2, scope: 2, commit: 2, work: 4, describe: 1 }),
        warm: cost(5, 2, { begin: 2, scope: 2, commit: 2, work: 4 }),
    },
    'the list, four at once': {
        cold: cost(3, 4, { work: 8, describe: 1 }),
        warm: cost(2, 4, { work: 8 }),
    },
}

/** A request may return a check of what it did, which runs outside its measure. */
const checked = async (result: unknown) => {
    if (typeof result === 'function') await (result as () => Promise<void>)()
}

describe('what a request costs on the RDS Data API', () => {
    test.each(Object.keys(requests))('%s, on a server that has just started and again', async (name) => {
        const run = requests[name]!
        const cold = await dataApi.measure(run, { cold: true })
        await checked(cold.result)
        const warm = await dataApi.measure(run)
        await checked(warm.result)
        expect(cold.cost, `${name}, cold:\n${cold.statements.join('\n')}`).toEqual(BUDGETS[name]!.cold)
        expect(warm.cost, `${name}, warm:\n${warm.statements.join('\n')}`).toEqual(BUDGETS[name]!.warm)
    })
})

describe('what the kit’s own writes and lookups cost a new server, which is what they cost a warm one', () => {
    const hash = () => randomUUID().replaceAll('-', '').repeat(2)
    const oneTransaction = (work: number) => cost(work + 3, 1, { begin: 1, scope: 1, commit: 1, work })
    const token = async () => {
        const minted = { label: 'cli', hash: hash(), expiresAt: null, secondFactor: false }
        const owner = `user_${randomUUID()}`
        await insertPersonalToken(db, { ...team, ...minted, userId: owner, audit: { actorUserId: owner } })
        return minted.hash
    }

    /** What each needs first, which is not measured, then the call that is. */
    const calls: Record<string, [DataApiCost, () => Promise<() => Promise<unknown>>]> = {
        'an audit row of a change a provider made': [
            oneTransaction(1),
            async () => () => {
                const event = { action: 'membership.removed', subjectType: 'Membership', subjectId: 'user_bo' } as const
                return recordAuditEvent(db, { ...team, ...event, actorUserId: 'user_ana' })
            },
        ],
        'a job submitted, with its audit row': [
            oneTransaction(3),
            async () => () =>
                submitJob(db, { start: async () => undefined }, { ...team, ...job }, (trx, { id }) =>
                    recordAuditEventIn(db, trx, {
                        ...{ orgId: team.orgId, actorUserId: 'user_ana', action: 'job.submitted' },
                        ...{ subjectType: 'Job', subjectId: id },
                    }),
                ),
        ],
        // Its status and its timeline; then its webhook event, in a transaction of its own.
        'a job’s move': [
            cost(11, 1, { begin: 2, scope: 2, commit: 2, work: 5 }),
            async () => {
                const { id } = await submitted()
                return () => recordJobStatus(db, team.tenantId, id, 'running')
            },
        ],
        'a notice in the bell': [
            oneTransaction(1),
            async () => () => {
                const payload = { docketId: '1', label: 'a docket', orgName: 'Depot' }
                return insertNotification(db, {
                    ...{ ...team, recipientUserId: 'user_ana', kind: 'docket.flagged', payload },
                })
            },
        ],
        'a personal token checked': [
            oneTransaction(2),
            async () => {
                const known = await token()
                return () => findAndTouchLivePersonalToken(db, team.tenantId, known)
            },
        ],
        'a personal token that is not known': [
            oneTransaction(1),
            async () => () => findDeadPersonalToken(db, team.tenantId, hash()),
        ],
        'a refused personal token recorded': [
            oneTransaction(1),
            async () => () => {
                const refused = { ...team, userId: 'user_ana', credentialId: randomUUID(), reason: 'revoked' } as const
                return recordFailedSignIn(db, refused, new Date(Date.now() + 120_000))
            },
        ],
        'a service caller’s poll for jobs': [
            cost(1, 1, { work: 1 }),
            async () => () => listServiceJobs(db, team.tenantId, team.orgId),
        ],
        // The job, then whether a later attempt of it exists.
        'whom a job’s end concerns': [
            cost(2, 1, { work: 2 }),
            async () => {
                const { id } = await submitted()
                return () => jobKindAndOrg(db, team.tenantId, id)
            },
        ],
    }

    test.each(Object.keys(calls))('%s', async (name) => {
        const [budget, prepare] = calls[name]!
        const first = await prepare()
        const again = await prepare()
        const cold = await dataApi.measure(first, { cold: true })
        const warm = await dataApi.measure(again)
        expect(cold.cost, `${name}, cold:\n${cold.statements.join('\n')}`).toEqual(budget)
        expect(warm.cost, `${name}, warm:\n${warm.statements.join('\n')}`).toEqual(budget)
    })
})

describe('what queueing webhook events costs (safeinsights/sssb#1338)', () => {
    // Every second event of a batch is a second team's, which has no endpoint.
    const annex = randomUUID()
    const events = (count: number) =>
        Array.from({ length: count }, (_, i) => ({
            orgId: i % 2 === 0 ? team.orgId : annex,
            kind: 'docket.filed' as const,
            payload: { docketId: `d-${i}`, label: 'a docket', orgId: team.orgId },
        }))
    const queue = async (count: number) => {
        const work = () =>
            db.withTenant(team.tenantId, (trx) =>
                count === 1
                    ? enqueueWebhookEventIn(db, trx, events(1)[0]!)
                    : enqueueWebhookEventsIn(db, trx, events(count)),
            )
        const cold = await dataApi.measure(work, { cold: true })
        const warm = await dataApi.measure(work)
        return { queued: warm.result, cold: cold.cost, warm: warm.cost }
    }

    test('100 events for a team and 100 for another, in one call, cost what one event does', async () => {
        await createEndpoint(db, {
            ...team,
            url: 'https://depot.example.test/in',
            eventKinds: ['docket.filed'],
            secret: 'whsec_budget',
            createdBy: 'user_ana',
        })
        // The tenant in scope, the team's endpoints, one insert: every value cast, so a new server asks nothing.
        const once = cost(6, 1, { begin: 1, scope: 1, commit: 1, work: 3 })
        const budget = { cold: once, warm: once }
        expect(await queue(1)).toEqual({ queued: 1, ...budget })
        expect(await queue(200), 'the first team’s 100 have an endpoint').toEqual({ queued: 100, ...budget })
        // 200 deliveries are cast; more, too long a statement cast, are asked about once.
        expect(await queue(400), '200 deliveries').toEqual({ queued: 200, ...budget })
        expect((await queue(402)).cold.byKind, '201 deliveries').toMatchObject({ work: 3, describe: 2 })
        expect((await queue(0)).warm.byKind.work).toBe(0)
    })
})

describe('what a long list costs (safeinsights/sssb#1350)', () => {
    test('100 audit rows cost what one does, and 1,000 are recorded in one transaction', async () => {
        const actor = `user_${randomUUID()}`
        // Every column given, and each detail as large as one may be: the most a row costs in a statement.
        const rows = (count: number) =>
            Array.from({ length: count }, (_, i) => ({
                orgId: team.orgId,
                actorUserId: actor,
                credential: { kind: 'api-token' as const, id: `t-${i}` },
                action: 'docket.filed' as never,
                subjectType: 'Docket' as never,
                subjectId: `d-${i}`,
                detail: { note: 'x '.repeat((AUDIT_DETAIL_MAX_BYTES - 20) / 2) },
            }))
        const record = (count: number) => () =>
            db.withTenant(team.tenantId, (trx) => recordAuditEventsIn(db, trx, rows(count)))
        const warm = async (count: number) => {
            await dataApi.measure(record(count))
            return (await dataApi.measure(record(count))).cost
        }
        const one = await warm(1)
        expect(one).toEqual(cost(4, 1, { begin: 1, scope: 1, commit: 1, work: 1 }))
        expect(await warm(100)).toEqual(one)
        expect(await warm(1_000)).toEqual(cost(8, 1, { begin: 1, scope: 1, commit: 1, work: 5 }))
        // Up to 140 rows are cast, which a new server asks nothing about; more would be too long a statement cast.
        const cold = async (count: number) => (await dataApi.measure(record(count), { cold: true })).cost
        expect(await cold(140)).toEqual(one)
        expect(await cold(141)).toEqual(cost(6, 1, { begin: 1, scope: 1, commit: 1, work: 1, describe: 2 }))
        const recorded = await db
            .getDb()
            .selectFrom('audit_events')
            .select((eb) => eb.fn.countAll<string>().as('n'))
            .where('actor_user_id', '=', actor)
            .executeTakeFirstOrThrow()
        expect(Number(recorded.n)).toBe(2 * 1_101 + 140 + 141)
    })

    test.each([
        // Cast, a NULL detail is longer than one that is given; uncast, it is shorter.
        [140, null],
        [200, { n: 1 }],
    ])('%i audit rows fit a statement at their longest', async (count, detail) => {
        // The time bound, as under a world clock, which is more text than the database's own.
        const clocked = { ...db, now: () => new Date() }
        const bare = { orgId: team.orgId, actorUserId: 'user_ana', action: 'docket.filed', subjectType: 'Docket' }
        const rows = Array.from({ length: count }, () => ({ ...bare, detail }) as never)
        const { cost: made } = await dataApi.measure(() =>
            db.withTenant(team.tenantId, (trx) => recordAuditEventsIn(clocked, trx, rows)),
        )
        expect(made.byKind.work).toBe(1)
    })

    test('a restore that undid a thousand erasures in a tenant can have its replay started', async () => {
        const targets = Array.from({ length: 1_000 }, () => ({ requestId: randomUUID(), entry: { v: 1 } }))
        expect(await addReplayTargets(db, team.tenantId, 'plan', targets)).toBe(1_000)
        expect(await addReplayTargets(db, team.tenantId, 'plan', targets), 'none is new').toBe(0)
        await dropReplayTargets(
            db,
            team.tenantId,
            targets.map((target) => target.requestId),
        )
    })
})

describe('how the calls are counted', () => {
    const calls = async (work: () => Promise<unknown>) => (await dataApi.measure(work, { cold: true })).cost

    test('calls made at once add to the count and not to the chain', async () => {
        const tenants = () => db.getDb().selectFrom('tenants').select('id').execute()
        const measured = await calls(async () => {
            await Promise.all([tenants(), tenants(), tenants()])
            await tenants()
        })
        expect(measured).toEqual(cost(2, 3, { work: 4 }))
    })

    test('a transaction whose first statement cannot be described is still the code’s own', async () => {
        const inside = await calls(() =>
            db
                .getDb()
                .transaction()
                .execute((trx) =>
                    trx
                        .selectFrom('no_such_table' as 'tenants')
                        .select('id')
                        .where('id', '=', 'a')
                        .execute(),
                )
                .catch(() => undefined),
        )
        expect(inside.byKind).toMatchObject({ begin: 1, rollback: 1, describe: 2, work: 0 })
    })

    test('work that throws is thrown, and what a timer does later is counted nowhere', async () => {
        let later: Promise<unknown> | undefined
        const throwing = dataApi.measure(async () => {
            later = new Promise((resolve) => setTimeout(resolve, 60)).then(() =>
                db.getDb().selectFrom('tenants').select('id').execute(),
            )
            throw new Error('mine')
        })
        await expect(throwing).rejects.toThrow('mine')
        const next = await calls(async () => {
            await new Promise((resolve) => setTimeout(resolve, 80))
            await db.getDb().selectFrom('tenants').select('id').execute()
        })
        await later
        expect(next).toEqual(cost(1, 1, { work: 1 }))
    })
})
