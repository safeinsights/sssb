import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, test } from 'vitest'
import { recordAuditEventIn } from '../../db/audit'
import { keysetPage } from '../../db/keyset'
import { getNotificationsForRecipient } from '../../db/notifications'
import { recordSighting } from '../../db/people-directory'
import { sessionOrgOf, sessionTenantOf } from '../../db/session-scope'
import { recordSessionSignIn } from '../../db/sign-ins'
import type { AuthUser } from '../../ports/auth'
import { emulatedDataApi, type DataApiCallKind, type DataApiCost } from '../../testing/contract'
import { orgRowsOf } from '../org-rows'

/**
 * WHAT A REQUEST MAY COST ON THE RDS DATA API (safeinsights/sssb#1234): the calls of a handful of representative
 * requests, each on a server that has just started (cold) and on one that has answered it before (warm), asserted
 * exactly. A change that adds a call fails here, and names the request and the kind of call; one that saves a call
 * fails too, and lowers the budget in the same PR, so the saving stays.
 *
 * The requests are the kit's own functions in the order a route runs them, over the fixture's tables: the auth port's
 * binding read, the session's team from it, then the route's work. They are a session's under the provider's
 * organizations, as a deployment has them.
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
})

const docket = () => ({
    tenant_id: team.tenantId,
    org_id: team.orgId,
    label: 'a docket',
    body: 'text',
    created_by_user_id: 'user_ana',
})

/** What `auth.requireUser()` does in the database: reads the session's team row, checks it, and keeps it for the user. */
async function signedIn(): Promise<AuthUser> {
    const user = { id: 'user_ana', tenantSlug: team.tenantSlug, orgSlug: team.orgSlug } as AuthUser
    const rows = orgRowsOf(db)
    const [row] = await rows.bindings([user.orgSlug], user.tenantSlug)
    rows.accepted?.(user, row!)
    return user
}

const requests: Record<string, () => Promise<unknown>> = {
    'a list': async () => {
        const org = (await sessionOrgOf(db, await signedIn()))!
        const page = await keysetPage(db, { tenantId: org.tenantId, after: null, limit: 20 }, (trx) =>
            trx.selectFrom('dockets').select(['id', 'label', 'status', 'created_at']).where('org_id', '=', org.id),
        )
        expect(page.rows.length).toBeGreaterThan(0)
    },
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
    // The two best-effort writes of a session's first request in a process, side by side as the auth port starts them.
    // Neither looks the team up again: the binding read's row names it.
    'a first sighting': async () => {
        await signedIn()
        const deadline = new Date(Date.now() + 60_000)
        const { tenantId, orgId } = team
        const session = randomUUID().replace(/-/g, '').slice(0, 16)
        const [seen, recorded] = await Promise.all([
            recordSighting(
                db,
                { tenantId, orgId, userId: 'user_ana', providerOrgId: null, name: 'Ana', email: null },
                deadline,
            ),
            recordSessionSignIn(db, { tenantId, orgId, userId: 'user_ana', session }, deadline),
        ])
        expect([seen, recorded]).toEqual([true, 'written'])
    },
    'the list, four at once': () => Promise.all([0, 1, 2, 3].map(() => requests['a list']!())),
}

const cost = (chain: number, mostOpen: number, kinds: Partial<Record<DataApiCallKind, number>>): DataApiCost => {
    const byKind = { begin: 0, commit: 0, rollback: 0, scope: 0, describe: 0, work: 0, ...kinds }
    return { calls: Object.values(byKind).reduce((sum, n) => sum + n, 0), mostOpen, chain, byKind }
}

/**
 * The budgets. `work` is the statements the code asks for; `describe` is what the driver asks about them. Cold, that is
 * the driver's opening call (the binding read casts its parameters, so nothing is asked about it), then one for each new
 * statement in the transaction, whose scope is cast too.
 */
const BUDGETS: Record<string, { cold: DataApiCost; warm: DataApiCost }> = {
    'a list': {
        cold: cost(7, 1, { begin: 1, scope: 1, commit: 1, work: 2, describe: 2 }),
        warm: cost(5, 1, { begin: 1, scope: 1, commit: 1, work: 2 }),
    },
    'a create': {
        cold: cost(9, 1, { begin: 1, scope: 1, commit: 1, work: 3, describe: 3 }),
        warm: cost(6, 1, { begin: 1, scope: 1, commit: 1, work: 3 }),
    },
    "the bell's feed": {
        cold: cost(9, 1, { begin: 1, scope: 1, commit: 1, work: 3, describe: 3 }),
        warm: cost(6, 1, { begin: 1, scope: 1, commit: 1, work: 3 }),
    },
    'a first sighting': {
        cold: cost(7, 2, { begin: 2, scope: 2, commit: 2, work: 3, describe: 3 }),
        warm: cost(5, 2, { begin: 2, scope: 2, commit: 2, work: 3 }),
    },
    'the list, four at once': {
        cold: cost(7, 4, { begin: 4, scope: 4, commit: 4, work: 8, describe: 5 }),
        warm: cost(5, 4, { begin: 4, scope: 4, commit: 4, work: 8 }),
    },
}

describe('what a request costs on the RDS Data API', () => {
    test.each(Object.keys(requests))('%s, on a server that has just started and again', async (name) => {
        const run = requests[name]!
        const cold = await dataApi.measure(run, { cold: true })
        const warm = await dataApi.measure(run)
        expect(cold.cost, `${name}, cold:\n${cold.statements.join('\n')}`).toEqual(BUDGETS[name]!.cold)
        expect(warm.cost, `${name}, warm:\n${warm.statements.join('\n')}`).toEqual(BUDGETS[name]!.warm)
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
