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
    downloadExport: vi.fn(async () => ({ url: 'https://storage.example.test/copy' })),
    approveRequest: vi.fn(async () => ({ id: 'req-2', state: 'held' })),
    resumeRequest: vi.fn(async () => ({ id: 'req-2', state: 'held' })),
    cancelRequest: vi.fn(async () => ({ id: 'req-2', state: 'cancelled' })),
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
    downloadExport: service.downloadExport,
    approveRequest: service.approveRequest,
    resumeRequest: service.resumeRequest,
    cancelRequest: service.cancelRequest,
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
    for (const call of Object.values(service)) call.mockClear()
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

    it('sends a caller with nothing set up to set one up', async () => {
        const { askForCopy } = await import('./personal-data-routes')
        covers.value = true
        const nothingSetUp: AuthUser = { ...PERSON }
        delete nothingSetUp.secondFactor
        await expect(askForCopy(nothingSetUp, SCOPE, { by: 'self', subjectUserId: 'user_1' })).rejects.toMatchObject({
            enrol: true,
        })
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

    it('asks for one to download a copy, and to approve or resume an erasure, but not to cancel one', async () => {
        const { moveErasure, redirectToCopy, stepUpForPersonalData } = await import('./personal-data-routes')
        covers.value = true
        await expect(redirectToCopy(passed(11), { tenantId: 't' }, 'req-1')).rejects.toBeInstanceOf(
            SecondFactorStepUpError,
        )
        expect(service.downloadExport).not.toHaveBeenCalled()
        expect((await redirectToCopy(passed(0), { tenantId: 't' }, 'req-1')).status).toBe(303)
        // An app's download route answers the browser's check with this alone, before it navigates.
        await expect(stepUpForPersonalData(PERSON)).rejects.toBeInstanceOf(SecondFactorStepUpError)
        await expect(stepUpForPersonalData(passed(0))).resolves.toBeUndefined()
        for (const move of ['approve', 'resume'] as const) {
            await expect(moveErasure(move, PERSON, { tenantId: 't' }, 'req-2')).rejects.toBeInstanceOf(
                SecondFactorStepUpError,
            )
        }
        expect(service.approveRequest).not.toHaveBeenCalled()
        expect(service.resumeRequest).not.toHaveBeenCalled()
        // A cancel only keeps the data: it asks for nothing.
        expect((await moveErasure('cancel', PERSON, { tenantId: 't' }, 'req-2')).status).toBe(200)
        expect((await moveErasure('approve', passed(0), { tenantId: 't' }, 'req-2')).status).toBe(200)
    })
})
