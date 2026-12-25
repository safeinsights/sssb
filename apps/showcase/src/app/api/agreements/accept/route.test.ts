import { fakeDb } from '@sssb/kit/adapters/fake/db'
import { bumpAgreementVersion, listAgreementsForTenant } from '@sssb/kit/db/agreements'
import { tenantIdForSlug } from '@sssb/kit/db/tenant-lookup'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { AuthRequiredError } from '@sssb/kit/ports/errors'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { POST } from './route'

// The registry alone is stood in for (a real import trips server-only in a test env): who is signed in, and the
// simulated database. The route, its guard, the ability rules and the tables are the real ones.
const h = vi.hoisted(() => ({ requireUser: vi.fn() }))
vi.mock('@sssb/kit/adapters/index', async () => ({
    auth: { requireUser: h.requireUser },
    db: (await import('@sssb/kit/adapters/fake/db')).fakeDb,
}))

const person: AuthUser = {
    id: 'user-acceptance-probe',
    name: 'Dana Okoye',
    email: 'dana.okoye@example.test',
    emailVerified: true,
    role: 'member',
    locale: 'en',
    tenantSlug: 'northwind',
    orgSlug: 'frontline',
    restricted: false,
}

/** An agreement of the person's own tenant, at a version past its first, and one of another tenant. */
let tenantId: string
let agreementId: string
let version: number
let foreignId: string

const accepted = () =>
    fakeDb.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('agreement_acceptances')
            .select(['id', 'agreement_id', 'agreement_version', 'user_id', 'metadata'])
            .where('user_id', 'in', [person.id, 'user-someone-else'])
            .execute(),
    )

const accept = (body: unknown, headers: Record<string, string> = {}) =>
    POST(
        new Request('http://localhost/api/agreements/accept', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers },
            body: JSON.stringify(body),
        }),
    )

beforeAll(async () => {
    process.env.APP_DATA_DIR = makeTestTmpDir('app-agreements-accept-')
    await fakeDb.ready()
    const agreementIn = async (tenantSlug: string) => {
        const id = (await tenantIdForSlug(fakeDb, tenantSlug))!
        return { tenantId: id, agreementId: (await listAgreementsForTenant(fakeDb, id))[0]!.id }
    }
    ;({ tenantId, agreementId } = await agreementIn(person.tenantSlug))
    version = (await bumpAgreementVersion(fakeDb, tenantId, agreementId, new Date()))!.version
    foreignId = (await agreementIn('pinebrook')).agreementId
}, 120_000)
afterAll(() => {
    delete process.env.APP_DATA_DIR
})
beforeEach(() => {
    h.requireUser.mockReset().mockResolvedValue(person)
})

describe('POST /api/agreements/accept', () => {
    test.each([
        ['no id', {}],
        ['an id that is no uuid', { agreementId: 'tos' }],
    ])('answers 400 for %s, and records nothing', async (_, body) => {
        const response = await accept(body)

        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'invalid-agreement' })
        expect(await accepted()).toEqual([])
    })

    test("answers alike for an agreement that does not exist and another tenant's, and records nothing", async () => {
        for (const id of ['00000000-0000-4000-8000-000000000000', foreignId]) {
            const response = await accept({ agreementId: id })

            expect(response.status).toBe(404)
            expect(await response.json()).toEqual({ error: 'unknown agreement' })
        }
        expect(await accepted()).toEqual([])
    })

    test('refuses a request from another site, and one from nobody, and records nothing', async () => {
        expect((await accept({ agreementId }, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
        expect(h.requireUser).not.toHaveBeenCalled()

        h.requireUser.mockRejectedValue(new AuthRequiredError())
        expect((await accept({ agreementId })).status).toBe(401)
        expect(await accepted()).toEqual([])
    })

    test("records the session's person at the agreement's current version, whatever the body says, and audits it", async () => {
        const response = await accept(
            { agreementId, version: 99, userId: 'user-someone-else' },
            { 'user-agent': 'x'.repeat(300) },
        )

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ ok: true, version })
        const rows = await accepted()
        expect(rows).toEqual([
            {
                id: expect.any(String),
                agreement_id: agreementId,
                agreement_version: version,
                user_id: person.id,
                metadata: { userAgent: 'x'.repeat(256) },
            },
        ])
        const audit = await fakeDb.withTenant(tenantId, (trx) =>
            trx
                .selectFrom('audit_events')
                .select(['action', 'actor_user_id', 'detail'])
                .where('subject_id', '=', rows[0]!.id)
                .execute(),
        )
        expect(audit).toEqual([{ action: 'agreement.accepted', actor_user_id: person.id, detail: { version } }])
    })
})
