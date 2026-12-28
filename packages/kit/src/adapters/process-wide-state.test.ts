import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetProcessState } from '../core/process-state'
import { simulatedProviderOrgId } from '../core/org-binding'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthUser } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { makeTestTmpDir } from '../testing/tmp-dir'

/**
 * Two copies of the kit in one process (safeinsights/sssb#1252), as Next's bundler loads one for pages and one for
 * route handlers: `vi.resetModules()` and a second import. What only saves a call, a duplicate row or a log line is
 * kept once for both; what `authorize` judges by stays each copy's own.
 */

// The adapter registry and what imports it load only on a server.
vi.mock('server-only', () => ({}))

const cookieStore = new Map<string, { value: string }>()
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => cookieStore.get(name),
        set: (name: string, value: string) => cookieStore.set(name, { value }),
        delete: (name: string) => cookieStore.delete(name),
    }),
}))

const tmp = makeTestTmpDir('app-process-wide-')
let world: DbPort
let team: { tenantId: string; orgId: string; providerOrgId: string }
beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    world = (await import('./fake/db')).fakeDb
    await world.ready()
    const tenantId = (await tenantIdForSlug(world, 'harbor'))!
    const orgId = (await orgIdForSlug(world, tenantId, 'depot'))!
    team = { tenantId, orgId, providerOrgId: simulatedProviderOrgId('depot') }
}, 120_000)
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

beforeEach(() => forgetProcessState())
afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
})

/** `load`'s module, from a fresh copy of the kit. */
async function copy<T>(load: () => Promise<T>): Promise<T> {
    vi.resetModules()
    return load()
}

/** The world's database as one copy holds it, a handle of its own, counting its tenant transactions in `writes`. */
let writes = 0
beforeEach(() => {
    writes = 0
})
const handle = (): DbPort => ({
    ...world,
    withTenant: (tenant, fn) => {
        writes += 1
        return world.withTenant(tenant, fn)
    },
})

const CREW: AuthUser = {
    id: 'fixture-crew',
    name: 'Cy Rigger',
    email: 'cy.rigger@example.test',
    emailVerified: true,
    locale: 'en',
    role: 'member',
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    restricted: false,
    session: { id: 'sess_fixture_process_wide' },
}

describe('kept once for every copy', () => {
    it("the sign-in recorder's memory: a session is written for the first copy alone", async () => {
        const load = () => import('./sign-in-audit')
        const [pages, routes] = [await copy(load), await copy(load)]
        expect(routes.signInAuditOf).not.toBe(pages.signInAuditOf)
        const [one, two] = [pages.signInAuditOf(handle()), routes.signInAuditOf(handle())]
        await one.seen({ user: CREW, org: team })
        expect(writes).toBe(1)
        await two.seen({ user: CREW, org: team })
        expect(writes).toBe(1)
        // Leaving the world, in either copy, reaches both, and is taken once: what one writes after it, both know.
        const { leaveWorld } = await copy(() => import('./world-epoch'))
        leaveWorld()
        await one.seen({ user: CREW, org: team })
        await two.seen({ user: CREW, org: team })
        expect(writes).toBe(2)
    })

    it("the people directory's memory: a person is written for the first copy alone", async () => {
        const load = () => import('./people-directory')
        const [pages, routes] = [await copy(load), await copy(load)]
        const [one, two] = [pages.peopleDirectoryOf(handle()), routes.peopleDirectoryOf(handle())]
        await one.seen!({ user: CREW, org: team })
        await two.seen!({ user: CREW, org: team })
        expect(writes).toBe(1)
        // Renamed since: the second copy reads the first's hash with the first's key, and sees the change.
        await two.seen!({ user: { ...CREW, name: 'Cy Splicer' }, org: team })
        expect(writes).toBe(2)
        await one.seen!({ user: { ...CREW, name: 'Cy Splicer' }, org: team })
        expect(writes).toBe(2)
        // The same sighting again once the world has closed: the next one may be another directory's, so it is written.
        await (await import('./fake/db')).closeFakeDb()
        await two.seen!({ user: { ...CREW, name: 'Cy Splicer' }, org: team })
        await one.seen!({ user: { ...CREW, name: 'Cy Splicer' }, org: team })
        expect(writes).toBe(3)
    })

    it("the auth port's: a binding both copies' ports refuse is audited once", async () => {
        await world
            .getDb()
            .updateTable('organizations')
            .set({ provider_org_id: 'org_other' })
            .where('id', '=', team.orgId)
            .execute()
        await (await import('./fake/auth')).devSignIn('fixture-hand')
        const load = () => import('./fake/simulated-auth')
        const [pages, routes] = [await copy(load), await copy(load)]
        for (const { simulatedAuth } of [pages, routes])
            expect(await simulatedAuth().getCurrentUser()).toMatchObject({ orgSlug: '', role: 'none' })
        const audited = await world
            .getDb()
            .selectFrom('audit_events')
            .select('id')
            .where('action', '=', 'org.binding-refused')
            .execute()
        expect(audited).toHaveLength(1)
    })

    it("Clerk's reverification setting: asked, and said to be off, once", async () => {
        vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', `pk_test_${btoa('clerk.fixture.test$')}`)
        const asked = vi.fn(async () => Response.json({ auth_config: { reverification: false } }))
        vi.stubGlobal('fetch', asked)
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const load = () => import('./real/clerk-reverification')
        const [pages, routes] = [await copy(load), await copy(load)]
        pages.checkClerkReverificationOnce()
        routes.checkClerkReverificationOnce()
        await vi.waitFor(() => expect(error).toHaveBeenCalled())
        expect(asked).toHaveBeenCalledTimes(1)
        expect(error).toHaveBeenCalledTimes(1)
    })

    it('a refused token: recorded, and its unmatched tokens said, once', async () => {
        const load = () => import('../server-lib/failed-sign-ins')
        const [pages, routes] = [await copy(load), await copy(load)]
        const refused = {
            tenantId: team.tenantId,
            orgId: team.orgId,
            userId: CREW.id,
            credentialId: '00000000-0000-4000-8000-00000000000c',
            reason: 'revoked' as const,
        }
        const deadline = new Date(Date.now() + 60_000)
        await pages.recordRefusedToken(handle(), refused, deadline)
        await routes.recordRefusedToken(handle(), refused, deadline)
        expect(writes).toBe(1)
        const lines: string[] = []
        const options = { now: () => 0, log: (line: string) => lines.push(line) }
        pages.noteUnmatchedToken(options)
        routes.noteUnmatchedToken(options)
        expect(lines).toHaveLength(1)
        // The refusal the second copy did not log is counted in the next line, whichever copy writes it.
        pages.noteUnmatchedToken({ ...options, now: () => 60_000 })
        expect(lines[1]).toContain('refused 2 personal API token(s)')
    })

    it('a once-per-process notice', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const load = () => import('./server-seam')
        const [pages, routes] = [await copy(load), await copy(load)]
        pages.warnSeamFailed(new Error('no berth'), 'nothing docks')
        routes.warnSeamFailed(new Error('no berth'), 'nothing docks')
        expect(warn).toHaveBeenCalledTimes(1)
        routes.warnSeamFailed(new Error('no berth'), 'nothing sails')
        expect(warn).toHaveBeenCalledTimes(2)
    })

    // Each module's notices and caches, by the name they are kept under: one kept in its module again is missing here.
    it.each<[string, () => Promise<unknown>]>([
        ['authorize.unread:v1', () => import('../authz/authorize')],
        ['registry:v1', () => import('./index')],
        ['dev-host.refused:v1', () => import('./dev-host')],
        ['clerk-auth.reinvited:v1', () => import('./real/auth')],
        ['audit-list.subjects:v1', () => import('../server-lib/audit-list')],
        ['notify.action-urls:v1', () => import('../server-lib/notify')],
        ['personal-tokens:v1', () => import('../server-lib/personal-tokens')],
        ['personal-tokens.kept:v1', () => import('../server-lib/personal-tokens')],
        ['inbound-intake:v1', () => import('../inbound-email/intake')],
        ['mailgun:v1', () => import('../service-auth/mailgun')],
    ])('%s', async (name, load) => {
        const kept = () => (globalThis as { [key: symbol]: unknown })[Symbol.for('sssb:' + name)]
        await copy(load)
        const first = kept()
        expect(first).toBeTypeOf('object')
        await copy(load)
        expect(kept()).toBe(first)
    })
})

describe('an error the shared simulated database throws', () => {
    it("is answered 507 by the copy that did not open it: a full hosted demo's world", async () => {
        const opened = await copy(() => import('../ports/errors'))
        const routes = await copy(() => import('../server-lib/route-respond'))
        const { DemoWorldFullError } = await import('../ports/errors')
        expect(DemoWorldFullError).not.toBe(opened.DemoWorldFullError)
        expect(routes.mapPortError(new opened.DemoWorldFullError())?.status).toBe(507)
        expect(routes.mapPortError(new Error('another'))).toBeUndefined()
        // A subclass is still told from the class, and from another copy's.
        class Fuller extends DemoWorldFullError {
            override name = 'Fuller'
        }
        expect(new Fuller()).toBeInstanceOf(DemoWorldFullError)
        expect(new Fuller()).toBeInstanceOf(Fuller)
        expect(new DemoWorldFullError()).not.toBeInstanceOf(Fuller)
    })
})

describe("each copy's own", () => {
    it('the rows authorize checks an org id against: a row one copy read is not known to another', async () => {
        const load = () => import('../db/session-org')
        const [pages, routes] = [await copy(load), await copy(load)]
        const note = (into: typeof pages) => {
            into.noteTenantRow({ id: team.tenantId, slug: 'harbor' })
            into.noteOrgRow({ id: team.orgId, tenantId: team.tenantId, slug: 'depot' })
        }
        note(pages)
        expect(pages.isSessionOrg(CREW, team.orgId)).toBe(true)
        expect(routes.isSessionOrg(CREW, team.orgId)).toBe(false)
        note(routes)
        expect(routes.isSessionOrg(CREW, team.orgId)).toBe(true)
    })

    it("a session's kept team, which only the copy that resolved the session answers from", async () => {
        const load = () => import('../db/session-org')
        const [pages, routes] = [await copy(load), await copy(load)]
        const row = { id: team.orgId, slug: 'depot', tenantId: team.tenantId, tenantSlug: 'harbor', db: world }
        pages.keepSessionOrg(CREW, { ...row, asOf: pages.orgWrites() })
        expect(pages.keptSessionOrg(world, CREW)).toMatchObject({ id: team.orgId })
        expect(routes.keptSessionOrg(world, CREW)).toBeNull()
        // The count of the kit's writes is the process's: one made by either copy drops what the other kept.
        routes.noteOrgWrite()
        expect(pages.keptSessionOrg(world, CREW)).toBeNull()
    })
})
