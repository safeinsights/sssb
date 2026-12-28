import { beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetProcessState, processState } from './process-state'

describe('processState', () => {
    beforeEach(() => forgetProcessState())

    it('gives every copy of the module one value, made once', async () => {
        const init = vi.fn(() => new Map<string, number>())
        const mine = processState('fixture-dockets:v1', init)
        mine.set('depot', 1)
        vi.resetModules()
        const copy = await import('./process-state')
        expect(copy.processState).not.toBe(processState)
        expect(copy.processState('fixture-dockets:v1', init)).toBe(mine)
        expect(init).toHaveBeenCalledTimes(1)
    })

    it('keeps names, and versions of a name, apart', () => {
        const first = processState('fixture-dockets:v1', () => ({ n: 1 }))
        expect(processState('fixture-dockets:v2', () => ({ n: 2 }))).toEqual({ n: 2 })
        expect(processState('fixture-wharves:v1', () => ({ n: 3 }))).toEqual({ n: 3 })
        expect(first).toEqual({ n: 1 })
    })

    it('forgets its own values, and no other symbol of the global object', () => {
        const other = Symbol.for('fixture.other')
        const holder = globalThis as { [key: symbol]: unknown }
        holder[other] = 'kept'
        const before = processState('fixture-dockets:v1', () => ({ n: 1 }))
        forgetProcessState()
        expect(processState('fixture-dockets:v1', () => ({ n: 1 }))).not.toBe(before)
        expect(holder[other]).toBe('kept')
        delete holder[other]
    })
})
