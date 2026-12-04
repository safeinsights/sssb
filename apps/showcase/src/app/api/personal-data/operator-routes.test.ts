// @vitest-environment node
// happy-dom (the default here) drops the forbidden `sec-*` request headers the cross-site guard reads.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '@sssb/kit/ports/auth'
import {
    AmbiguousAccountError,
    DatabaseUnavailableError,
    ForbiddenError,
    PreconditionFailedError,
} from '@sssb/kit/ports/errors'
import { GET as getRequests } from './requests/route'
import { GET as getHeldNotice } from './requests/[id]/route'
import { POST as postApprove } from './requests/[id]/approve/route'
import { POST as postPause } from './requests/[id]/pause/route'
import { POST as postResume } from './requests/[id]/resume/route'
import { POST as postFind } from './find/route'
import { POST as postPeopleErase } from './people/erase/route'
import { POST as postPeopleExport } from './people/export/route'
import { POST as postAcceptances } from './acceptances/route'

// Real authorize (pure abilities) and the real respond.ts run: only the adapters, the data modules and the service are
// faked, so what is under test is who is let through each operator route and what a refusal says.
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    covers: vi.fn(async () => false),
    listMembers: vi.fn(),
    findAccount: vi.fn(),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    getPersonalDataRequest: vi.fn(),
    listOpenPersonalDataRequests: vi.fn(),
    listPersonalDataRequestsOfPerson: vi.fn(),
    listUserAcceptanceRecords: vi.fn(),
    findErasedPseudonyms: vi.fn(),
    approveRequest: vi.fn(),
    resumeRequest: vi.fn(),
    pauseRequest: vi.fn(),
    requestExport: vi.fn(),
    requestErasure: vi.fn(),
    erasureLog: { current: null as unknown },
}))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: {
        requireUser: h.requireUser,
        secondFactorCoversPerson: h.covers,
        listMembers: h.listMembers,
        findAccount: h.findAccount,
    },
    db: {},
    storageInUse: null,
    isSimulated: false,
    get erasureLog() {
        return h.erasureLog.current
    },
}))
vi.mock('@sssb/kit/db/personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@sssb/kit/db/personal-data')>()),
    getPersonalDataRequest: h.getPersonalDataRequest,
    listOpenPersonalDataRequests: h.listOpenPersonalDataRequests,
    listPersonalDataRequestsOfPerson: h.listPersonalDataRequestsOfPerson,
}))
vi.mock('@sssb/kit/db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('@sssb/kit/db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug }))
vi.mock('@sssb/kit/db/agreements', () => ({ listUserAcceptanceRecords: h.listUserAcceptanceRecords }))
vi.mock('@sssb/kit/server-lib/personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@sssb/kit/server-lib/personal-data')>()),
    approveRequest: h.approveRequest,
    resumeRequest: h.resumeRequest,
    pauseRequest: h.pauseRequest,
    requestExport: h.requestExport,
    requestErasure: h.requestErasure,
    findErasedPseudonyms: h.findErasedPseudonyms,
}))

const ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'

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
const MEMBER = user()
const OPERATOR = user({ id: 'user-ops', role: 'admin', orgSlug: 'desk-ops' })
const TEAM_ADMIN = user({ id: 'user-lead', role: 'admin' })

const params = (id: string) => ({ params: Promise.resolve({ id }) })
const post = (path: string, body: unknown = {}) =>
    new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    })
const get = (path: string) => new Request(`http://localhost${path}`)
const shape = async (response: Response) => ({ status: response.status, body: await response.text() })

/** A held erasure of `user-bea`, as `getPersonalDataRequest` reads it. */
const held = (overrides: Record<string, unknown> = {}) => ({
    id: ID,
    kind: 'erase',
    state: 'held',
    subjectUserId: 'user-bea',
    subjectEmails: ['bea@example.test'],
    requestedBy: 'user-ops',
    holdUntil: '2026-12-09T00:00:00.000Z',
    pauseReason: null,
    lastError: null,
    createdAt: '2026-12-02T00:00:00.000Z',
    ...overrides,
})

beforeEach(() => {
    for (const [key, fn] of Object.entries(h)) if (key !== 'erasureLog') (fn as ReturnType<typeof vi.fn>).mockReset()
    h.erasureLog.current = null
    h.covers.mockResolvedValue(false)
    h.requireUser.mockResolvedValue(OPERATOR)
    h.tenantIdForSlug.mockResolvedValue('tenant-northwind')
    h.orgIdForSlug.mockResolvedValue('org-frontline')
    h.getPersonalDataRequest.mockResolvedValue(held())
    h.listOpenPersonalDataRequests.mockResolvedValue([held()])
    h.listPersonalDataRequestsOfPerson.mockResolvedValue([])
    h.listMembers.mockResolvedValue([
        { id: 'user-bea', name: 'Bea', email: 'bea.team@example.test', role: 'member', status: 'active' },
    ])
    h.approveRequest.mockResolvedValue({ id: ID, state: 'held' })
    h.resumeRequest.mockResolvedValue({ id: ID, state: 'held' })
    h.pauseRequest.mockResolvedValue({ id: ID, state: 'paused' })
    h.requestExport.mockResolvedValue({ request: { id: ID, state: 'requested' }, created: true })
    h.requestErasure.mockResolvedValue({ request: { id: ID, state: 'held' }, created: true })
})

describe('GET /api/personal-data/requests (the operators’ list)', () => {
    test('an operator reads the open requests, shaped for the screen', async () => {
        const response = await getRequests(get('/api/personal-data/requests'))
        expect(response.status).toBe(200)
        const { requests } = (await response.json()) as { requests: { requestId: string; actions: string[] }[] }
        expect(requests).toEqual([expect.objectContaining({ requestId: ID, actions: ['pause', 'cancel'] })])
    })

    test.each([
        ['a member', MEMBER],
        ['a team admin', TEAM_ADMIN],
    ])('%s is refused (403) before the table is read', async (_name, someone) => {
        h.requireUser.mockResolvedValue(someone)
        expect((await getRequests(get('/api/personal-data/requests'))).status).toBe(403)
        expect(h.listOpenPersonalDataRequests).not.toHaveBeenCalled()
    })
})

describe('GET /api/personal-data/requests/[id] (the page a held notice opens)', () => {
    const open = (id = ID) => getHeldNotice(get(`/api/personal-data/requests/${id}`), params(id))

    test('a team admin of a team the person is in sees it, by the address the team’s list shows', async () => {
        h.requireUser.mockResolvedValue(TEAM_ADMIN)
        const response = await open()
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({
            notice: { requestId: ID, email: 'bea.team@example.test', holdUntil: '2026-12-09T00:00:00.000Z' },
        })
    })

    test('an operator sees it too', async () => {
        h.listMembers.mockResolvedValue([])
        expect((await open()).status).toBe(200)
    })

    test('a team admin whose team the person is not in hears what a missing request hears', async () => {
        h.requireUser.mockResolvedValue(TEAM_ADMIN)
        h.listMembers.mockResolvedValue([])
        const outside = await shape(await open())
        h.getPersonalDataRequest.mockResolvedValue(null)
        expect(outside).toEqual(await shape(await open(OTHER_ID)))
        expect(outside.status).toBe(404)
    })

    test.each([
        ['a plain member', MEMBER],
        ['the person themselves', user({ id: 'user-bea', role: 'admin' })],
    ])('%s is refused as a missing request is', async (_name, someone) => {
        h.requireUser.mockResolvedValue(someone)
        const refused = await shape(await open())
        h.getPersonalDataRequest.mockResolvedValue(null)
        expect(refused).toEqual(await shape(await open(OTHER_ID)))
        expect(refused.status).toBe(404)
    })

    test('a request that is not held, not an erasure, or an id that cannot be one is the same 404', async () => {
        h.getPersonalDataRequest.mockResolvedValue(held({ state: 'paused' }))
        expect((await open()).status).toBe(404)
        h.getPersonalDataRequest.mockResolvedValue(held({ kind: 'export' }))
        expect((await open()).status).toBe(404)
        expect((await open('not-a-uuid')).status).toBe(404)
    })
})

describe.each([
    ['approve', postApprove, () => h.approveRequest],
    ['resume', postResume, () => h.resumeRequest],
])('POST /api/personal-data/requests/[id]/%s (the operators’ alone)', (action, handler, service) => {
    const act = (id = ID) => handler(post(`/api/personal-data/requests/${id}/${action}`), params(id))

    test('an operator moves it', async () => {
        expect((await act()).status).toBe(200)
        expect(service()).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ tenantId: 'tenant-northwind', requestId: ID }),
        )
    })

    test.each([
        ['a member', MEMBER],
        ['a team admin', TEAM_ADMIN],
    ])('%s is refused (403), the same whether or not the id names a request', async (_name, someone) => {
        h.requireUser.mockResolvedValue(someone)
        const existing = await shape(await act(ID))
        h.getPersonalDataRequest.mockResolvedValue(null)
        expect(existing).toEqual(await shape(await act(OTHER_ID)))
        expect(existing.status).toBe(403)
        expect(service()).not.toHaveBeenCalled()
    })

    test('409 for a request in another state', async () => {
        service().mockRejectedValue(new PreconditionFailedError('wrong state'))
        expect((await act()).status).toBe(409)
    })
})

describe('POST /api/personal-data/requests/[id]/pause', () => {
    const pause = (reason: unknown = 'handover', id = ID) =>
        postPause(post(`/api/personal-data/requests/${id}/pause`, { reason }), params(id))

    test('a team admin pauses a held erasure of a member of their team, as that team', async () => {
        h.requireUser.mockResolvedValue(TEAM_ADMIN)
        expect((await pause()).status).toBe(200)
        expect(h.pauseRequest).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ by: 'team-admin', orgId: 'org-frontline', reason: 'handover' }),
        )
    })

    test('an operator pauses as an operator', async () => {
        expect((await pause('dispute')).status).toBe(200)
        expect(h.pauseRequest).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ by: 'operator', reason: 'dispute' }),
        )
    })

    test('a team admin whose team the person is not in (the service refuses) hears what a missing request hears', async () => {
        h.requireUser.mockResolvedValue(TEAM_ADMIN)
        h.pauseRequest.mockRejectedValue(new ForbiddenError('not in your team'))
        const outside = await shape(await pause())
        h.getPersonalDataRequest.mockResolvedValue(null)
        expect(outside).toEqual(await shape(await pause('handover', OTHER_ID)))
        expect(outside.status).toBe(404)
    })

    test.each([
        ['a member', MEMBER],
        ['the person themselves, an admin', user({ id: 'user-bea', role: 'admin' })],
    ])('%s may not pause (404, as a missing request)', async (_name, someone) => {
        h.requireUser.mockResolvedValue(someone)
        expect((await pause()).status).toBe(404)
        expect(h.pauseRequest).not.toHaveBeenCalled()
    })

    test('a team admin may not pause one that is not held, and a reason must be a known code', async () => {
        h.requireUser.mockResolvedValue(TEAM_ADMIN)
        h.getPersonalDataRequest.mockResolvedValue(held({ state: 'requested' }))
        expect((await pause()).status).toBe(404)
        h.getPersonalDataRequest.mockResolvedValue(held())
        expect((await pause('because I said so')).status).toBe(400)
        expect((await pause(null)).status).toBe(400)
        expect(h.pauseRequest).not.toHaveBeenCalled()
        // A bad reason is judged before any request is looked up: the same answer for an id that names one and one that does not.
        h.getPersonalDataRequest.mockResolvedValue(null)
        expect((await pause('because I said so', OTHER_ID)).status).toBe(400)
    })
})

describe('the operators’ lookups and starts', () => {
    test('find: an operator finds a person by address, and sees whether they have open requests', async () => {
        h.findAccount.mockResolvedValue({ id: 'user-bea', name: 'Bea', emails: ['bea@example.test'] })
        h.listPersonalDataRequestsOfPerson.mockResolvedValue([held({ state: 'held' })])
        const response = await postFind(post('/api/personal-data/find', { email: 'bea@example.test' }))
        expect(await response.json()).toEqual({
            found: {
                userId: 'user-bea',
                name: 'Bea',
                emails: ['bea@example.test'],
                openErase: true,
                openExport: false,
            },
        })
        h.findAccount.mockResolvedValue(null)
        expect((await postFind(post('/api/personal-data/find', { email: 'nobody@example.test' }))).status).toBe(404)
        h.findAccount.mockRejectedValue(new AmbiguousAccountError())
        expect((await postFind(post('/api/personal-data/find', { email: 'twice@example.test' }))).status).toBe(409)
        // Matched by its class, never its text: a plain error that says the same words is not the port's refusal.
        h.findAccount.mockRejectedValue(new Error('more than one account in this tenant holds that address'))
        await expect(postFind(post('/api/personal-data/find', { email: 'text@example.test' }))).rejects.toThrow()
        // Any other failure keeps its own answer: the provider down is not an ambiguous address.
        h.findAccount.mockRejectedValue(new DatabaseUnavailableError('resuming', 'the database is waking'))
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        expect((await postFind(post('/api/personal-data/find', { email: 'down@example.test' }))).status).toBe(503)
    })

    test.each([
        ['find', postFind, '/api/personal-data/find', { email: 'bea@example.test' }],
        ['people/export', postPeopleExport, '/api/personal-data/people/export', { userId: 'user-bea' }],
        ['people/erase', postPeopleErase, '/api/personal-data/people/erase', { userId: 'user-bea' }],
        ['acceptances', postAcceptances, '/api/personal-data/acceptances', { email: 'bea@example.test' }],
    ])(
        '%s is the operators’ alone: a member and a team admin are refused (403)',
        async (_name, handler, path, body) => {
            for (const someone of [MEMBER, TEAM_ADMIN]) {
                h.requireUser.mockResolvedValue(someone)
                expect((await handler(post(path, body))).status).toBe(403)
            }
            expect(h.findAccount).not.toHaveBeenCalled()
            expect(h.requestExport).not.toHaveBeenCalled()
            expect(h.requestErasure).not.toHaveBeenCalled()
            expect(h.findErasedPseudonyms).not.toHaveBeenCalled()
        },
    )

    test.each([
        ['people/export', postPeopleExport, '/api/personal-data/people/export'],
        ['people/erase', postPeopleErase, '/api/personal-data/people/erase'],
    ])(
        '%s: a person naming their OWN id is refused too: it is the operators’ route, not a way round the policy',
        async (_n, handler, path) => {
            for (const someone of [MEMBER, TEAM_ADMIN]) {
                h.requireUser.mockResolvedValue(someone)
                expect((await handler(post(path, { userId: someone.id }))).status).toBe(403)
            }
            expect(h.requestExport).not.toHaveBeenCalled()
            expect(h.requestErasure).not.toHaveBeenCalled()
        },
    )

    test('an operator asks for someone’s copy and starts someone’s erasure, as an operator', async () => {
        expect((await postPeopleExport(post('/api/personal-data/people/export', { userId: 'user-bea' }))).status).toBe(
            200,
        )
        expect(h.requestExport).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ by: 'operator', subjectUserId: 'user-bea' }),
        )
        expect((await postPeopleErase(post('/api/personal-data/people/erase', { userId: 'user-bea' }))).status).toBe(
            200,
        )
        expect(h.requestErasure).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ by: 'operator', subjectUserId: 'user-bea' }),
        )
        expect((await postPeopleExport(post('/api/personal-data/people/export', {}))).status).toBe(400)
    })

    test('acceptances: the acceptances kept under the pseudonyms of the erased people who held the address', async () => {
        h.erasureLog.current = { storage: {}, key: async () => 'k' }
        h.findErasedPseudonyms.mockResolvedValue(['erased:aaaa'])
        h.listUserAcceptanceRecords.mockResolvedValue([
            { agreementId: 'agr-1', title: 'Terms', kind: 'tos', version: 2, acceptedAt: '2026-11-01T00:00:00.000Z' },
        ])
        const response = await postAcceptances(post('/api/personal-data/acceptances', { email: 'bea@example.test' }))
        expect(await response.json()).toEqual({
            hits: [
                {
                    pseudonym: 'erased:aaaa',
                    acceptances: [{ agreementId: 'agr-1', version: 2, acceptedAt: '2026-11-01T00:00:00.000Z' }],
                },
            ],
        })
        h.erasureLog.current = null
        expect(
            (await postAcceptances(post('/api/personal-data/acceptances', { email: 'bea@example.test' }))).status,
        ).toBe(501)
    })
})

describe('a step-up on an operator’s own session (safeinsights/sssb#421)', () => {
    test('approving an erasure with a stale second factor answers 403, naming the step-up, and approves nothing', async () => {
        h.covers.mockResolvedValue(true)
        h.requireUser.mockResolvedValue({
            ...OPERATOR,
            secondFactor: { factors: ['authenticator'], backupCodes: true },
            sessionSecondFactor: { ageMinutes: 30 },
        })
        const response = await postApprove(
            new Request(`http://localhost/api/personal-data/requests/${ID}/approve`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: '{}',
            }),
            { params: Promise.resolve({ id: ID }) },
        )
        expect(response.status).toBe(403)
        expect(await response.json()).toMatchObject({ error: 'second-factor-step-up' })
        expect(h.approveRequest).not.toHaveBeenCalled()
    })
})
