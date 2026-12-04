// @vitest-environment node
// happy-dom (the default here) drops the forbidden `sec-*` request headers the cross-site guard reads.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { AuthRequiredError, PreconditionFailedError } from '@sssb/kit/ports/errors'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { GET as getView } from './route'
import { POST as postErase } from './erase/route'
import { POST as postExport } from './export/route'
import { GET as getDownload } from './export/[id]/download/route'
import { POST as postCancel } from './requests/[id]/cancel/route'

// Real authorize (pure abilities) and the real respond.ts run: only the adapters, the data module and the service are
// faked. Low-entropy fixture ids and slugs (gitleaks): no hex, no real UUIDs but the shape the routes check.
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    covers: vi.fn(async () => false),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    listPersonalDataRequestsOfPerson: vi.fn(),
    getPersonalDataRequest: vi.fn(),
    requestExport: vi.fn(),
    requestErasure: vi.fn(),
    cancelRequest: vi.fn(),
    downloadExport: vi.fn(),
    tenantOrgs: vi.fn(),
}))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: { requireUser: h.requireUser, secondFactorCoversPerson: h.covers },
    // `tenantOrgs` reads the tenant's orgs through `withTenant` and a query builder: answered here from `h.tenantOrgs`.
    db: {
        withTenant: (_tenantId: string, run: (trx: unknown) => unknown) => {
            const query: Record<string, unknown> = {}
            for (const step of ['selectFrom', 'select', 'where', 'orderBy']) query[step] = () => query
            query['execute'] = () => h.tenantOrgs()
            return run(query)
        },
    },
    storageInUse: null,
    erasureLog: null,
    isSimulated: false,
}))
vi.mock('@sssb/kit/db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('@sssb/kit/db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug }))
vi.mock('@sssb/kit/db/personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@sssb/kit/db/personal-data')>()),
    getPersonalDataRequest: h.getPersonalDataRequest,
    listPersonalDataRequestsOfPerson: h.listPersonalDataRequestsOfPerson,
}))
vi.mock('@sssb/kit/server-lib/personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@sssb/kit/server-lib/personal-data')>()),
    requestExport: h.requestExport,
    requestErasure: h.requestErasure,
    cancelRequest: h.cancelRequest,
    downloadExport: h.downloadExport,
}))
const { PersonalDataExportUnavailableError } = await import('@sssb/kit/server-lib/personal-data')

const ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'
const JSON_HEADERS = { 'content-type': 'application/json' }

function user(overrides: Partial<AuthUser> = {}): AuthUser {
    return {
        id: 'user-ada',
        name: 'Dana Okoye',
        email: 'dana.okoye@example.test',
        emailVerified: true,
        role: 'member',
        locale: 'en',
        tenantSlug: 'northwind',
        orgSlug: 'frontline',
        restricted: false,
        ...overrides,
    }
}
// An operator acts in the app's staff org ('ops') with standing; a team admin is an admin of an ordinary team.
const OPERATOR = user({ id: 'user-ops', role: 'admin', orgSlug: 'ops' })
const TEAM_ADMIN = user({ id: 'user-lead', role: 'admin' })

const params = (id: string) => ({ params: Promise.resolve({ id }) })
const post = (path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
    new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { ...JSON_HEADERS, ...headers },
        body: JSON.stringify(body),
    })
const get = (path: string) => new Request(`http://localhost${path}`)

/** A request row as `getPersonalDataRequest` reads it. */
function row(overrides: Record<string, unknown> = {}) {
    return {
        id: ID,
        kind: 'erase',
        state: 'held',
        subjectUserId: 'user-ada',
        requestedBy: 'user-ada',
        ...overrides,
    }
}

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.covers.mockResolvedValue(false)
    h.requireUser.mockResolvedValue(user())
    h.tenantIdForSlug.mockResolvedValue('tenant-northwind')
    h.orgIdForSlug.mockResolvedValue('org-frontline')
    h.listPersonalDataRequestsOfPerson.mockResolvedValue([])
    h.getPersonalDataRequest.mockResolvedValue(row())
    h.requestExport.mockResolvedValue({ request: { id: ID, state: 'requested' }, created: true })
    h.requestErasure.mockResolvedValue({ request: { id: ID, state: 'held' }, created: true })
    h.cancelRequest.mockResolvedValue({ id: ID, state: 'cancelled' })
    h.downloadExport.mockResolvedValue({ url: 'https://files.example.test/copy.zip?sig=x' })
    h.tenantOrgs.mockResolvedValue([
        { id: 'org-frontline', slug: 'frontline' },
        { id: 'org-ops', slug: 'ops' },
    ])
})

describe('GET /api/personal-data (the signed-in person’s own view)', () => {
    test('answers the view of the session’s own person', async () => {
        const response = await getView(get('/api/personal-data'))
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({
            email: 'dana.okoye@example.test',
            offers: { export: false },
            erase: null,
            export: null,
        })
        // Read for the session's own person, in the session's own tenant.
        expect(h.listPersonalDataRequestsOfPerson).toHaveBeenCalledWith(
            expect.anything(),
            'tenant-northwind',
            'user-ada',
        )
    })

    test('a person with the role none (no standing) still reads their own', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'none', restricted: true }))
        expect((await getView(get('/api/personal-data'))).status).toBe(200)
    })

    test('401 signed out, and 404 when the session’s org is gone', async () => {
        h.requireUser.mockRejectedValue(new AuthRequiredError())
        expect((await getView(get('/api/personal-data'))).status).toBe(401)
        h.requireUser.mockResolvedValue(user())
        h.orgIdForSlug.mockResolvedValue(null)
        expect((await getView(get('/api/personal-data'))).status).toBe(404)
    })
})

describe('a person with no membership (no active org) uses self-service', () => {
    const NO_ORG = () => h.requireUser.mockResolvedValue(user({ role: 'none', restricted: true, orgSlug: '' }))

    test('reads their own view, and asks to be erased, recorded in the staff org', async () => {
        NO_ORG()
        expect((await getView(get('/api/personal-data'))).status).toBe(200)
        const response = await postErase(post('/api/personal-data/erase', { confirm: 'dana.okoye@example.test' }))
        expect(response.status).toBe(200)
        expect(h.requestErasure).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ by: 'self', subjectUserId: 'user-ada', orgId: 'org-ops' }),
        )
    })

    test('falls back to the tenant’s first org when it has no staff org', async () => {
        NO_ORG()
        h.tenantOrgs.mockResolvedValue([{ id: 'org-frontline', slug: 'frontline' }])
        expect((await postExport(post('/api/personal-data/export'))).status).toBe(200)
        expect(h.requestExport).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ orgId: 'org-frontline' }),
        )
    })

    test('404 when the tenant has no org at all', async () => {
        NO_ORG()
        h.tenantOrgs.mockResolvedValue([])
        expect((await getView(get('/api/personal-data'))).status).toBe(404)
    })
})

describe('POST /api/personal-data/export (ask for a copy)', () => {
    test('asks as the session’s own person, whatever the body says', async () => {
        const response = await postExport(post('/api/personal-data/export', { userId: 'user-someone-else' }))
        expect(response.status).toBe(200)
        expect(h.requestExport).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                by: 'self',
                subjectUserId: 'user-ada',
                actor: expect.objectContaining({ userId: 'user-ada' }),
            }),
        )
    })

    test('501 where the app keeps no storage, 409 while an erasure is open', async () => {
        h.requestExport.mockRejectedValueOnce(new PersonalDataExportUnavailableError())
        expect((await postExport(post('/api/personal-data/export'))).status).toBe(501)
        h.requestExport.mockRejectedValueOnce(new PreconditionFailedError('an erasure is open'))
        const conflict = await postExport(post('/api/personal-data/export'))
        expect(conflict.status).toBe(409)
        expect(await conflict.json()).toEqual({ error: 'conflict' })
    })

    test('a cross-site POST is refused before anything runs', async () => {
        const response = await postExport(post('/api/personal-data/export', {}, { 'sec-fetch-site': 'cross-site' }))
        expect(response.status).toBe(403)
        expect(h.requestExport).not.toHaveBeenCalled()
    })
})

describe('POST /api/personal-data/erase (ask to be erased)', () => {
    const ask = (confirm: unknown, extra: Record<string, unknown> = {}) =>
        postErase(post('/api/personal-data/erase', { confirm, ...extra }))

    test('erases the session’s own person once their address is typed in full, in any case', async () => {
        const response = await ask('  Dana.Okoye@Example.test ', { userId: 'user-someone-else' })
        expect(response.status).toBe(200)
        expect(h.requestErasure).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ by: 'self', subjectUserId: 'user-ada' }),
        )
    })

    test.each([
        ['another address', 'someone@example.test'],
        ['nothing', undefined],
        ['a number', 7],
        ['a prefix', 'dana'],
    ])('refuses %s as the confirmation (400), asking nobody to be erased', async (_name, confirm) => {
        expect((await ask(confirm)).status).toBe(400)
        expect(h.requestErasure).not.toHaveBeenCalled()
    })

    test('401 signed out, and 409 for a request already past asking', async () => {
        h.requireUser.mockRejectedValue(new AuthRequiredError())
        expect((await ask('dana.okoye@example.test')).status).toBe(401)
        h.requireUser.mockResolvedValue(user())
        h.requestErasure.mockRejectedValue(new PreconditionFailedError('a move was lost'))
        expect((await ask('dana.okoye@example.test')).status).toBe(409)
    })
})

describe('GET /api/personal-data/export/[id]/download (a copy goes to the person it is about, and to nobody else)', () => {
    const exportRow = (overrides: Record<string, unknown> = {}) =>
        row({ kind: 'export', state: 'done', requestedBy: 'user-ada', ...overrides })
    const download = (id: string) => getDownload(get(`/api/personal-data/export/${id}/download`), params(id))

    test('redirects the person to a short-lived link to their own copy', async () => {
        h.getPersonalDataRequest.mockResolvedValue(exportRow())
        const response = await download(ID)
        expect(response.status).toBe(303)
        expect(response.headers.get('location')).toBe('https://files.example.test/copy.zip?sig=x')
        expect(h.downloadExport).toHaveBeenCalledOnce()
    })

    test('a download another site sent the person’s browser to is refused, and the link is never cached', async () => {
        h.getPersonalDataRequest.mockResolvedValue(exportRow())
        for (const site of ['cross-site', 'same-site']) {
            const refused = await getDownload(
                new Request(`http://localhost/api/personal-data/export/${ID}/download`, {
                    headers: { 'sec-fetch-site': site },
                }),
                params(ID),
            )
            expect(refused.status).toBe(403)
        }
        expect(h.downloadExport).not.toHaveBeenCalled()
        const own = await getDownload(
            new Request(`http://localhost/api/personal-data/export/${ID}/download`, {
                headers: { 'sec-fetch-site': 'same-origin' },
            }),
            params(ID),
        )
        expect(own.status).toBe(303)
        expect(own.headers.get('cache-control')).toBe('no-store')
    })

    test('an OPERATOR is refused someone else’s copy, and told what a missing copy is told', async () => {
        h.requireUser.mockResolvedValue(OPERATOR)
        h.getPersonalDataRequest.mockResolvedValue(exportRow())
        const refused = await download(ID)
        h.getPersonalDataRequest.mockResolvedValue(null)
        const missing = await download(OTHER_ID)
        expect(refused.status).toBe(404)
        expect({ status: refused.status, body: await refused.text() }).toEqual({
            status: missing.status,
            body: await missing.text(),
        })
        expect(h.downloadExport).not.toHaveBeenCalled()
    })

    test.each([
        ['another person', user({ id: 'user-bea' })],
        ['a team admin', TEAM_ADMIN],
    ])('%s is refused it, as a missing copy is', async (_name, someone) => {
        h.requireUser.mockResolvedValue(someone)
        h.getPersonalDataRequest.mockResolvedValue(exportRow())
        expect((await download(ID)).status).toBe(404)
        expect(h.downloadExport).not.toHaveBeenCalled()
    })

    test('an erasure’s id, a copy that has no subject, and an id that cannot be one are the same 404', async () => {
        h.getPersonalDataRequest.mockResolvedValue(row({ kind: 'erase' }))
        expect((await download(ID)).status).toBe(404)
        h.getPersonalDataRequest.mockResolvedValue(exportRow({ subjectUserId: null }))
        expect((await download(ID)).status).toBe(404)
        expect((await download('not-a-uuid')).status).toBe(404)
        expect(h.downloadExport).not.toHaveBeenCalled()
    })
})

describe('POST /api/personal-data/requests/[id]/cancel', () => {
    const cancel = (id: string) => postCancel(post(`/api/personal-data/requests/${id}/cancel`), params(id))

    test('the person cancels an erasure they started themselves, while it is held', async () => {
        const response = await cancel(ID)
        expect(response.status).toBe(200)
        // Only from the states a person may cancel from: an operator's pause in between is a lost race (409), not a cancel.
        expect(h.cancelRequest).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ tenantId: 'tenant-northwind', requestId: ID, from: ['requested', 'held'] }),
        )
    })

    test.each([
        ['one an operator started', row({ requestedBy: 'user-ops' })],
        ['one that is already running', row({ state: 'running' })],
        ['someone else’s', row({ subjectUserId: 'user-bea', requestedBy: 'user-bea' })],
    ])('the person may not cancel %s (404, as a missing request)', async (_name, found) => {
        h.getPersonalDataRequest.mockResolvedValue(found)
        expect((await cancel(ID)).status).toBe(404)
        expect(h.cancelRequest).not.toHaveBeenCalled()
    })

    test('a TEAM ADMIN may not cancel, and hears what a missing request hears', async () => {
        h.requireUser.mockResolvedValue(TEAM_ADMIN)
        const refused = await cancel(ID)
        h.getPersonalDataRequest.mockResolvedValue(null)
        const missing = await cancel(OTHER_ID)
        expect(refused.status).toBe(404)
        expect({ status: refused.status, body: await refused.text() }).toEqual({
            status: missing.status,
            body: await missing.text(),
        })
        expect(h.cancelRequest).not.toHaveBeenCalled()
    })

    test('an operator cancels any erasure, even one an operator started', async () => {
        h.requireUser.mockResolvedValue(OPERATOR)
        h.getPersonalDataRequest.mockResolvedValue(row({ requestedBy: 'user-ops', state: 'paused' }))
        expect((await cancel(ID)).status).toBe(200)
        // From any state it can still be cancelled from: no narrowing to the one it was read in.
        expect(h.cancelRequest.mock.calls.at(-1)?.[1]).not.toHaveProperty('from')
    })

    test('a copy’s id, an id that cannot be one, and a request that moved meanwhile', async () => {
        h.getPersonalDataRequest.mockResolvedValue(row({ kind: 'export' }))
        expect((await cancel(ID)).status).toBe(404)
        expect((await cancel('not-a-uuid')).status).toBe(404)
        h.getPersonalDataRequest.mockResolvedValue(row())
        h.cancelRequest.mockRejectedValue(new PreconditionFailedError('it started erasing'))
        expect((await cancel(ID)).status).toBe(409)
    })
})

/**
 * The step-up, where the deployment requires a second factor of the caller and their session has
 * not passed one recently: every personal-data action answers 403 `second-factor-step-up`, which the browser's dialog
 * reads, and never the 404 a refusal of someone else's request gets. A person who is not the subject is still told the
 * request is missing, before anything is asked of them.
 */
describe('a step-up, where the requirement covers the caller and their second factor is stale', () => {
    const stale = () =>
        user({
            secondFactor: { factors: ['authenticator'], backupCodes: true },
            sessionSecondFactor: { ageMinutes: 30 },
        })
    const fresh = () => ({ ...stale(), sessionSecondFactor: { ageMinutes: 0 } })
    const exportRow = () => row({ kind: 'export', state: 'done' })
    const download = (query = '') => getDownload(get(`/api/personal-data/export/${ID}/download${query}`), params(ID))

    beforeEach(() => {
        h.covers.mockResolvedValue(true)
        h.requireUser.mockResolvedValue(stale())
        h.getPersonalDataRequest.mockResolvedValue(exportRow())
    })

    test('the download, its check and the asks for a copy and an erasure answer 403, naming the step-up', async () => {
        for (const refused of [
            await download(),
            await download('?check'),
            await postExport(post('/api/personal-data/export')),
        ]) {
            expect(refused.status).toBe(403)
            expect(await refused.json()).toEqual({ error: 'second-factor-step-up', maxAgeMinutes: 10, enrol: false })
        }
        expect(h.downloadExport).not.toHaveBeenCalled()
        expect(h.requestExport).not.toHaveBeenCalled()
    })

    test('a fresh one passes: the check answers 204 and reads no copy, and the download follows', async () => {
        h.requireUser.mockResolvedValue(fresh())
        const checked = await download('?check')
        expect(checked.status).toBe(204)
        expect(h.downloadExport).not.toHaveBeenCalled()
        expect((await download()).status).toBe(303)
    })

    test('a stranger is told the copy is missing, by the check too, and is asked for nothing', async () => {
        h.requireUser.mockResolvedValue({ ...stale(), id: 'user-bea' })
        for (const refused of [await download(), await download('?check')]) {
            expect(refused.status).toBe(404)
        }
        expect(h.downloadExport).not.toHaveBeenCalled()
    })
})
