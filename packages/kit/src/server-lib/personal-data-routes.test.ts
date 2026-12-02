import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthUser } from '../ports/auth'

// The route helpers over a faked registry and service: what is under test is the clock a hold is counted from, and what
// each helper hands the service.
const h = vi.hoisted(() => ({
    simulated: { current: false },
    worldNow: vi.fn(),
    requestErasure: vi.fn(),
    requestExport: vi.fn(),
    approveRequest: vi.fn(),
}))
vi.mock('../adapters/index', () => ({
    get isSimulated() {
        return h.simulated.current
    },
    auth: {},
    db: {},
    storageInUse: null,
    erasureLog: null,
}))
vi.mock('../adapters/fake/clock', () => ({ worldNow: h.worldNow }))
vi.mock('./personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./personal-data')>()),
    requestErasure: h.requestErasure,
    requestExport: h.requestExport,
    approveRequest: h.approveRequest,
}))
const { askForCopy, askForErasure, moveErasure, routeNow } = await import('./personal-data-routes')

const user = { id: 'user-ada' } as AuthUser
const scope = { tenantId: 'tenant-1', orgId: 'org-1' }
const WORLD = new Date('2027-01-15T00:00:00.000Z')

beforeEach(() => {
    h.simulated.current = false
    for (const fn of [h.worldNow, h.requestErasure, h.requestExport, h.approveRequest]) fn.mockReset()
    h.worldNow.mockReturnValue(WORLD)
    h.requestErasure.mockResolvedValue({ request: { id: 'r1', state: 'held' }, created: true })
    h.requestExport.mockResolvedValue({ request: { id: 'r2', state: 'requested' }, created: true })
    h.approveRequest.mockResolvedValue({ id: 'r1', state: 'held' })
})

describe('the clock a route counts a hold from', () => {
    it('is the real time in a real world, and never reads the world clock', () => {
        expect(Math.abs(routeNow().getTime() - Date.now())).toBeLessThan(1_000)
        expect(h.worldNow).not.toHaveBeenCalled()
    })

    it('is the world’s clock in a simulated one, so the Simulator’s clock runs a hold counted from it', async () => {
        h.simulated.current = true
        expect(routeNow()).toEqual(WORLD)
        await askForErasure(user, scope, { by: 'self', subjectUserId: user.id })
        await askForCopy(user, scope, { by: 'self', subjectUserId: user.id })
        await moveErasure('approve', user, scope, 'r1')
        expect(h.requestErasure).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ now: WORLD }))
        expect(h.requestExport).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ now: WORLD }))
        expect(h.approveRequest).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ now: WORLD }))
    })
})
