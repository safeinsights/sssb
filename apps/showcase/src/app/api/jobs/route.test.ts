import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { noteSessionOrg } from '@sssb/kit/testing/session-org'
import { GET, POST } from './route'
import { commits, TRX } from '../../../../tests/alongside'

// Real authorize (pure abilities) runs — only the adapters and data modules are faked. Low-entropy
// fixture ids/slugs (gitleaks): no hex, no UUIDs.
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    listJobs: vi.fn(),
    getSignedDownloadUrl: vi.fn(),
    submitJob: vi.fn(),
    recordAuditEventIn: vi.fn(),
}))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: { requireUser: h.requireUser },
    db: {},
    jobs: {},
    storage: { getSignedDownloadUrl: h.getSignedDownloadUrl },
}))
vi.mock('@sssb/kit/db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('@sssb/kit/db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug, orgBindingsForSlugs: async () => [] }))
vi.mock('@sssb/kit/db/jobs', () => ({ listJobs: h.listJobs, submitJob: h.submitJob }))
vi.mock('@sssb/kit/db/audit', () => ({ recordAuditEventIn: h.recordAuditEventIn }))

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

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.requireUser.mockResolvedValue(user())
    h.tenantIdForSlug.mockResolvedValue('tenant-northwind')
    h.orgIdForSlug.mockResolvedValue('org-frontline')
    noteSessionOrg({
        tenantSlug: 'northwind',
        tenantId: 'tenant-northwind',
        orgSlug: 'frontline',
        orgId: 'org-frontline',
    })
    h.listJobs.mockResolvedValue([])
    h.submitJob.mockImplementation(commits({ id: 'job-new' }))
})

describe('GET /api/jobs (list)', () => {
    test('returns the active org jobs, with a download URL only for a completed job that has a result', async () => {
        h.listJobs.mockResolvedValue([
            { id: 'job-1', status: 'completed', resultKey: 'results/job-1' },
            { id: 'job-2', status: 'running', resultKey: null },
        ])
        h.getSignedDownloadUrl.mockResolvedValue('/api/storage/results/job-1')

        const response = await GET(new Request('http://localhost/api/x'))

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({
            jobs: [
                {
                    id: 'job-1',
                    status: 'completed',
                    resultKey: 'results/job-1',
                    downloadUrl: '/api/storage/results/job-1',
                },
                { id: 'job-2', status: 'running', resultKey: null, downloadUrl: null },
            ],
        })
        expect(h.listJobs).toHaveBeenCalledWith({}, 'tenant-northwind', 'org-frontline', {
            requestedOnly: true,
            limit: 10,
        })
    })

    test('a restricted member may still READ (Job read = sameOrg; only create is gated on restricted)', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'restricted', restricted: true }))

        const response = await GET(new Request('http://localhost/api/x'))

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ jobs: [] })
    })

    test('403 for a person with the role none: no standing in the org, so no org-scoped read', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'none', restricted: true }))

        expect((await GET(new Request('http://localhost/api/x'))).status).toBe(403)
        expect(h.listJobs).not.toHaveBeenCalled()
    })
})

describe('POST /api/jobs (submit)', () => {
    const KIND = 'export-tickets'
    const submit = (kind: string, payload?: Record<string, unknown>) =>
        POST(
            new Request('http://h/api/jobs', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ kind, payload }),
            }),
        )

    test('records who submitted the job, so its end can reach them when the team has no admin', async () => {
        const response = await submit(KIND)

        expect(response.status).toBe(201)
        expect(h.submitJob).toHaveBeenCalledWith(
            {},
            {},
            {
                tenantId: 'tenant-northwind',
                orgId: 'org-frontline',
                kind: KIND,
                payload: { requestedBy: 'user-ada' },
                requestedBy: 'user-ada',
            },
            expect.any(Function),
        )
        expect(h.recordAuditEventIn).toHaveBeenCalledWith(
            {},
            TRX,
            expect.objectContaining({ action: 'job.submitted', subjectId: 'job-new' }),
        )
    })

    test('the person a handler reads from the payload is the session’s, whatever the body names', async () => {
        await submit(KIND, { attachmentId: 'a-1', requestedBy: 'a-colleague' })
        expect(h.submitJob.mock.calls[0]![2].payload).toEqual({ attachmentId: 'a-1', requestedBy: 'user-ada' })
    })

    test.each([
        ['restricted', true],
        ['none', true],
    ] as const)('403 for a person with the role %s, who may not start a job', async (role, restricted) => {
        h.requireUser.mockResolvedValue(user({ role, restricted }))
        expect((await submit(KIND)).status).toBe(403)
        expect(h.submitJob).not.toHaveBeenCalled()
    })

    test.each(['close-idle-tickets', 'digest-email', 'no-such-kind'])(
        '400 for %s, which no person may start: a sweep on the trail as the scheduler’s was the scheduler’s',
        async (kind) => {
            expect((await submit(kind)).status).toBe(400)
            expect(h.submitJob).not.toHaveBeenCalled()
        },
    )
})
