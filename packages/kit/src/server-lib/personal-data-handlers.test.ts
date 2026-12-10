// @vitest-environment node
// happy-dom (the default here) drops the forbidden `sec-*` request headers the cross-site guard reads.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthUser } from '../ports/auth'
import { AuthRequiredError, PreconditionFailedError } from '../ports/errors'

// The kit's own handlers over the fixture seam (its policy: `selfExport: true`). The real authorize (pure abilities),
// the real route helpers and the real `withPortErrors` run: only the adapter registry, the lookups and the request
// service are faked.
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    covers: vi.fn(async () => false),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    listPersonalDataRequestsOfPerson: vi.fn(),
    requestExport: vi.fn(),
}))
vi.mock('../adapters/index', () => ({
    auth: { requireUser: h.requireUser, secondFactorCoversPerson: h.covers },
    db: {},
    storageInUse: null,
    erasureLog: null,
    isSimulated: false,
}))
vi.mock('../db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('../db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug }))
vi.mock('../db/personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../db/personal-data')>()),
    listPersonalDataRequestsOfPerson: h.listPersonalDataRequestsOfPerson,
}))
vi.mock('./personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./personal-data')>()),
    requestExport: h.requestExport,
}))
const { PersonalDataExportUnavailableError } = await import('./personal-data')
const { askForOwnCopyPOST, ownDataGET } = await import('./personal-data-handlers')

const JSON_HEADERS = { 'content-type': 'application/json' }
const REQUEST_ID = '11111111-1111-4111-8111-111111111111'

function user(overrides: Partial<AuthUser> = {}): AuthUser {
    return {
        id: 'fixture-keeper',
        name: 'Ada Keeper',
        email: 'ada.keeper@example.test',
        emailVerified: true,
        role: 'member',
        locale: 'en',
        tenantSlug: 'harbor',
        orgSlug: 'lakeside',
        restricted: false,
        ...overrides,
    }
}

const request = (method: string, headers: Record<string, string> = {}) =>
    new Request('http://localhost/api/personal-data', {
        method,
        headers: method === 'GET' || method === 'HEAD' ? headers : { ...JSON_HEADERS, ...headers },
        ...(method === 'GET' || method === 'HEAD' ? {} : { body: '{}' }),
    })

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.covers.mockResolvedValue(false)
    h.requireUser.mockResolvedValue(user())
    h.tenantIdForSlug.mockResolvedValue('tenant-harbor')
    h.orgIdForSlug.mockResolvedValue('org-lakeside')
    h.listPersonalDataRequestsOfPerson.mockResolvedValue([])
    h.requestExport.mockResolvedValue({ request: { id: REQUEST_ID, state: 'requested' }, created: true })
})

describe('ownDataGET: the signed-in person’s own view', () => {
    it('answers the view of the session’s own person, read in the session’s own tenant', async () => {
        const response = await ownDataGET(request('GET'))
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({ email: 'ada.keeper@example.test', erase: null, export: null })
        expect(h.listPersonalDataRequestsOfPerson).toHaveBeenCalledWith(
            expect.anything(),
            'tenant-harbor',
            'fixture-keeper',
        )
    })

    it('answers a person with the role none (no standing): their own account is theirs', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'none', restricted: true }))
        expect((await ownDataGET(request('GET'))).status).toBe(200)
    })

    it('answers HEAD, which Next serves by calling the GET handler', async () => {
        expect((await ownDataGET(request('HEAD'))).status).toBe(200)
    })

    it('answers 401 to nobody signed in', async () => {
        h.requireUser.mockRejectedValue(new AuthRequiredError())
        expect((await ownDataGET(request('GET'))).status).toBe(401)
    })

    it('mounted under another verb, refuses with 405 before it reads anything', async () => {
        const response = await ownDataGET(request('POST'))
        expect(response.status).toBe(405)
        expect(response.headers.get('allow')).toBe('GET, HEAD')
        expect(h.requireUser).not.toHaveBeenCalled()
    })
})

describe('askForOwnCopyPOST: the signed-in person asks for a copy of their data', () => {
    it('asks for the session’s own copy, never one the body names', async () => {
        const response = await askForOwnCopyPOST(
            new Request('http://localhost/api/personal-data/export', {
                method: 'POST',
                headers: JSON_HEADERS,
                body: JSON.stringify({ subjectUserId: 'someone-else' }),
            }),
        )
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ ok: true, requestId: REQUEST_ID, state: 'requested' })
        expect(h.requestExport).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ by: 'self', subjectUserId: 'fixture-keeper', tenantId: 'tenant-harbor' }),
        )
    })

    it('refuses a cross-site request before anything runs', async () => {
        expect((await askForOwnCopyPOST(request('POST', { 'sec-fetch-site': 'cross-site' }))).status).toBe(403)
        expect(h.requireUser).not.toHaveBeenCalled()
        expect(h.requestExport).not.toHaveBeenCalled()
    })

    it('mounted as a read, refuses with 405: a cross-site navigation does not ask for a copy', async () => {
        for (const method of ['GET', 'HEAD']) {
            const response = await askForOwnCopyPOST(request(method, { 'sec-fetch-site': 'cross-site' }))
            expect(response.status, method).toBe(405)
            expect(response.headers.get('allow')).toBe('POST')
        }
        expect(h.requestExport).not.toHaveBeenCalled()
    })

    it('answers 501 where the app keeps no storage, and 409 while an erasure of the person is open', async () => {
        h.requestExport.mockRejectedValueOnce(new PersonalDataExportUnavailableError())
        expect((await askForOwnCopyPOST(request('POST'))).status).toBe(501)
        h.requestExport.mockRejectedValueOnce(new PreconditionFailedError('an erasure is open'))
        expect((await askForOwnCopyPOST(request('POST'))).status).toBe(409)
    })

    it('asks for a recent second factor where the deployment requires one of the person', async () => {
        h.covers.mockResolvedValue(true)
        const response = await askForOwnCopyPOST(request('POST'))
        expect(response.status).toBe(403)
        expect(await response.json()).toMatchObject({ error: 'second-factor-step-up', maxAgeMinutes: 10 })
        expect(h.requestExport).not.toHaveBeenCalled()
    })
})
