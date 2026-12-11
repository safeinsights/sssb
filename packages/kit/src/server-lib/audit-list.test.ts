import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { AuthUser } from '../ports/auth'
import { ForbiddenError, NotFoundError } from '../ports/errors'

// Who may read a team's audit trail as a list, and the scope it reads in (safeinsights/sssb#473), against the
// fixture's seed world (harbor: depot, annex; steward is the staff org).

const tmp = makeTestTmpDir('app-audit-list-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

function user(overrides: Partial<AuthUser>): AuthUser {
    return {
        id: 'user-ada',
        name: 'Ada',
        email: 'ada@example.test',
        emailVerified: true,
        role: 'admin',
        locale: 'en',
        tenantSlug: 'harbor',
        orgSlug: 'depot',
        restricted: false,
        ...overrides,
    }
}

async function deps() {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    return { db: fakeDb }
}

describe('authorizeAuditList', () => {
    it("mints the scope of the session's own tenant and org for its admins and staff", async () => {
        const { authorizeAuditList } = await import('./audit-list')
        const { tenantIdForSlug } = await import('../db/tenant-lookup')
        const { orgIdForSlug } = await import('../db/org-lookup')
        const { db } = await deps()
        const tenantId = await tenantIdForSlug(db, 'harbor')
        const orgId = await orgIdForSlug(db, tenantId!, 'depot')
        for (const role of ['admin', 'staff'] as const) {
            const scope = await authorizeAuditList({ db }, user({ role }))
            expect({ tenantId: scope.tenantId, orgId: scope.orgId, orgSlug: scope.orgSlug }).toEqual({
                tenantId,
                orgId,
                orgSlug: 'depot',
            })
            // Anchored to the org's row id, which the rows the list asks about carry, never its slug.
            expect(scope.actor).toMatchObject({ userId: 'user-ada', role, activeOrgId: orgId })
        }
    })

    it('refuses a member, a person without standing and a restricted one, before any lookup', async () => {
        const { authorizeAuditList } = await import('./audit-list')
        const { db } = await deps()
        for (const role of ['member', 'guest', 'none', 'restricted'] as const)
            await expect(
                authorizeAuditList({ db }, user({ role, restricted: role === 'restricted' || role === 'none' })),
            ).rejects.toBeInstanceOf(ForbiddenError)
    })

    it('answers an org with no row as not found, and only after authorizing', async () => {
        const { authorizeAuditList } = await import('./audit-list')
        const { db } = await deps()
        await expect(authorizeAuditList({ db }, user({ orgSlug: 'no-such-org' }))).rejects.toBeInstanceOf(NotFoundError)
        await expect(authorizeAuditList({ db }, user({ tenantSlug: 'no-such-tenant' }))).rejects.toBeInstanceOf(
            NotFoundError,
        )
        await expect(
            authorizeAuditList({ db }, user({ orgSlug: 'no-such-org', role: 'member' })),
        ).rejects.toBeInstanceOf(ForbiddenError)
    })
})

describe('canReadAuditList', () => {
    it('agrees with authorizeAuditList for each role, throwing for none', async () => {
        const { authorizeAuditList, canReadAuditList } = await import('./audit-list')
        const { db } = await deps()
        for (const role of ['admin', 'staff', 'member', 'guest', 'none', 'restricted'] as const) {
            const reader = user({ role, restricted: role === 'restricted' || role === 'none' })
            const admitted = await authorizeAuditList({ db }, reader).then(
                () => true,
                () => false,
            )
            expect(canReadAuditList(reader), role).toBe(admitted)
        }
    })

    it("reads the app's own subject when it names one", async () => {
        vi.resetModules()
        vi.doMock('@sssb/app-config/audit', () => ({
            auditListSubject: (u: AuthUser) => ({ type: 'Docket', orgId: u.orgSlug }),
        }))
        try {
            const { canReadAuditList } = await import('./audit-list')
            // The fixture's Docket admits any member with standing, where AuditEvent admits admins and staff only.
            expect(canReadAuditList(user({ role: 'member' }))).toBe(true)
        } finally {
            vi.doUnmock('@sssb/app-config/audit')
            vi.resetModules()
        }
    })
})

describe("the subject the list is read on: the audit seam's auditListSubject", () => {
    afterEach(() => {
        vi.doUnmock('@sssb/app-config/audit')
        vi.resetModules()
    })

    async function withSeam(auditListSubject: unknown) {
        vi.doMock('@sssb/app-config/audit', () => ({ auditListSubject }))
        return import('./audit-list')
    }

    it("is SSSB's AuditEvent on the session's org when the app exports none", async () => {
        const { auditListSubjectFor } = await import('./audit-list')
        expect(auditListSubjectFor(user({}))).toEqual({ type: 'AuditEvent', orgId: 'depot' })
    })

    it("is the app's own subject when it exports one", async () => {
        const { auditListSubjectFor } = await withSeam((u: AuthUser) => ({ type: 'Docket', orgId: u.orgSlug }))
        expect(auditListSubjectFor(user({}))).toEqual({ type: 'Docket', orgId: 'depot' })
    })

    it("refuses one that names one of SSSB's other subjects, which anyone may read", async () => {
        const { auditListSubjectFor, authorizeAuditList } = await withSeam((u: AuthUser) => ({
            type: 'Notification',
            ownerId: u.id,
        }))
        expect(() => auditListSubjectFor(user({ role: 'none' }))).toThrow(/names Notification, one of SSSB's own/)
        const { db } = await deps()
        await expect(authorizeAuditList({ db }, user({ role: 'none' }))).rejects.toThrow(/one of SSSB's own/)
    })

    it('refuses a class instance, whose fields a copy would not keep', async () => {
        class Desk {
            readonly type = 'Docket'
            get orgId() {
                return 'depot'
            }
        }
        const { auditListSubjectFor } = await withSeam(() => new Desk())
        expect(() => auditListSubjectFor(user({}))).toThrow(/class instance/)
    })

    it('refuses an export that is not a function, or a function that returns no subject', async () => {
        expect(() => vi.isMockFunction).not.toThrow()
        const notFunction = await withSeam({ type: 'Docket' })
        expect(() => notFunction.auditListSubjectFor(user({}))).toThrow(/not a function/)
        vi.doUnmock('@sssb/app-config/audit')
        vi.resetModules()
        const noSubject = await withSeam(() => null)
        expect(() => noSubject.auditListSubjectFor(user({}))).toThrow(/returned no subject/)
    })
})
