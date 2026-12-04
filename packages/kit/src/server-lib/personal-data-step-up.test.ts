import { beforeEach, describe, expect, it, vi } from 'vitest'
import { secondFactorState } from '../core/second-factor'
import type { AuthUser } from '../ports/auth'
import { SecondFactorStepUpError } from '../ports/errors'

/**
 * Asking for a copy of a person's data, or for their erasure, asks for a recent second factor where the deployment
 * requires one of the caller (safeinsights/sssb#421), and changes nothing where it requires none. The service and the
 * adapters are stood in for: what is under test is the gate before them.
 */
const covers = vi.hoisted(() => ({ value: false as boolean | undefined }))
const service = vi.hoisted(() => ({
    requestExport: vi.fn(async () => ({ request: { id: 'req-1', state: 'requested' } })),
    requestErasure: vi.fn(async () => ({ request: { id: 'req-2', state: 'held' } })),
}))
vi.mock('../adapters/index', () => ({
    auth: {
        get secondFactorCoversPerson() {
            return covers.value === undefined ? undefined : async () => covers.value
        },
    },
    db: {},
    erasureLog: {},
    isSimulated: true,
    storageInUse: {},
}))
vi.mock('./personal-data', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    requestExport: service.requestExport,
    requestErasure: service.requestErasure,
}))

const ENROLLED = secondFactorState({ authenticator: true, phone: false, backupCodes: true })
const PERSON: AuthUser = {
    id: 'user_1',
    name: 'Pat',
    email: 'pat@example.test',
    emailVerified: true,
    secondFactor: ENROLLED,
    locale: 'en',
    role: 'member',
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    restricted: false,
}
const SCOPE = { tenantId: 't', orgId: 'o' }
const passed = (ageMinutes: number): AuthUser => ({ ...PERSON, sessionSecondFactor: { ageMinutes } })

beforeEach(() => {
    covers.value = false
    service.requestExport.mockClear()
    service.requestErasure.mockClear()
})

describe('a copy or an erasure where the deployment requires a second factor of the caller', () => {
    it('asks for one in the last ten minutes, before the service is asked, for the person and an operator alike', async () => {
        const { askForCopy, askForErasure, PERSONAL_DATA_STEP_UP_MINUTES } = await import('./personal-data-routes')
        expect(PERSONAL_DATA_STEP_UP_MINUTES).toBe(10)
        covers.value = true
        for (const by of ['self', 'operator'] as const) {
            service.requestExport.mockClear()
            service.requestErasure.mockClear()
            const input = { by, subjectUserId: 'user_1' }
            await expect(askForCopy(passed(11), SCOPE, input)).rejects.toBeInstanceOf(SecondFactorStepUpError)
            await expect(askForErasure(PERSON, SCOPE, input)).rejects.toMatchObject({ maxAgeMinutes: 10, enrol: false })
            expect(service.requestExport).not.toHaveBeenCalled()
            expect(service.requestErasure).not.toHaveBeenCalled()
            expect((await askForCopy(passed(10), SCOPE, input)).status).toBe(200)
            expect((await askForErasure(passed(0), SCOPE, input)).status).toBe(200)
        }
    })

    it('asks for nothing where it requires none, or the port cannot say', async () => {
        const { askForCopy, askForErasure } = await import('./personal-data-routes')
        for (const value of [false, undefined]) {
            covers.value = value
            expect((await askForCopy(PERSON, SCOPE, { by: 'self', subjectUserId: 'user_1' })).status).toBe(200)
            expect((await askForErasure(PERSON, SCOPE, { by: 'self', subjectUserId: 'user_1' })).status).toBe(200)
        }
        expect(service.requestExport).toHaveBeenCalledTimes(2)
    })
})
