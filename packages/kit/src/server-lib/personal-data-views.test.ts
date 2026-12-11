import { describe, expect, it } from 'vitest'
import type { PersonalDataRequest } from '../db/personal-data'
import { buildOperatorRow, buildSelfView } from './personal-data-views'

const NOW = new Date('2026-12-02T12:00:00.000Z')
const policy = { selfErase: 'request', selfExport: true, holdDays: 7 } as const

function request(over: Partial<PersonalDataRequest>): PersonalDataRequest {
    return {
        id: 'request-1',
        kind: 'erase',
        state: 'held',
        subjectUserId: 'user-ada',
        subjectEmails: ['ada@example.test'],
        pseudonym: null,
        unlinked: null,
        requestedBy: 'user-ada',
        pauseReason: null,
        lastError: null,
        attempts: 0,
        holdUntil: '2026-12-09T00:00:00.000Z',
        nextRunAt: null,
        artifactKey: null,
        expiresAt: null,
        createdAt: '2026-12-02T00:00:00.000Z',
        updatedAt: '2026-12-02T00:00:00.000Z',
        completedAt: null,
        accountOutcome: null,
        step3Done: null,
        replayWaitingSince: null,
        ...over,
    }
}

const view = (requests: PersonalDataRequest[], over: { hasStorage?: boolean; mayCancel?: boolean } = {}) =>
    buildSelfView({
        email: 'ada@example.test',
        policy,
        hasStorage: over.hasStorage ?? true,
        requests,
        mayCancel: () => over.mayCancel ?? true,
        now: NOW,
    })

describe('buildSelfView', () => {
    it('offers what the policy and the storage allow', () => {
        expect(view([]).offers).toEqual({ export: true, erase: 'request', holdDays: 7 })
        expect(view([], { hasStorage: false }).offers.export).toBe(false)
        expect(
            buildSelfView({
                email: 'a@example.test',
                policy: { selfErase: 'none', selfExport: false, holdDays: 0 },
                hasStorage: true,
                requests: [],
                mayCancel: () => false,
            }).offers,
        ).toEqual({ export: false, erase: 'none', holdDays: 0 })
    })

    it('shows the open erasure, and whether the person may cancel it as the caller decided', () => {
        const open = view([request({})])
        expect(open.erase).toEqual({
            requestId: 'request-1',
            state: 'held',
            holdUntil: '2026-12-09T00:00:00.000Z',
            canCancel: true,
        })
        expect(view([request({})], { mayCancel: false }).erase?.canCancel).toBe(false)
        // A cancelled erasure is not open.
        expect(view([request({ state: 'cancelled' })]).erase).toBeNull()
    })

    it('shows the latest copy; a done one past its expiry reads as expired, and a too-large one says so', () => {
        const copy = (over: Partial<PersonalDataRequest>) => request({ kind: 'export', ...over })
        expect(view([copy({ state: 'done', expiresAt: '2026-12-09T00:00:00.000Z' })]).export).toMatchObject({
            state: 'done',
            tooLarge: false,
        })
        expect(view([copy({ state: 'done', expiresAt: '2026-12-02T11:59:59.000Z' })]).export?.state).toBe('expired')
        expect(view([copy({ state: 'blocked', lastError: 'export.too-large' })]).export).toMatchObject({
            state: 'blocked',
            tooLarge: true,
        })
        expect(view([copy({ state: 'blocked', lastError: 'export.timeout' })]).export?.tooLarge).toBe(false)
        // The newest request comes first, and is the one shown.
        expect(
            view([copy({ id: 'new', state: 'requested' }), copy({ id: 'old', state: 'done' })]).export?.requestId,
        ).toBe('new')
    })
})

describe('buildOperatorRow', () => {
    it.each([
        ['requested', ['approve', 'pause', 'cancel']],
        ['held', ['pause', 'cancel']],
        ['paused', ['resume', 'cancel']],
        ['blocked', ['cancel']],
        ['running', []],
        ['settling', []],
    ])('offers an operator, on an erasure in %s, %j', (state, actions) => {
        expect(buildOperatorRow(request({ state: state as PersonalDataRequest['state'] })).actions).toEqual(actions)
    })

    it('offers nothing on a copy, and names the person by their first address, or nobody', () => {
        expect(buildOperatorRow(request({ kind: 'export', state: 'requested' })).actions).toEqual([])
        expect(buildOperatorRow(request({})).email).toBe('ada@example.test')
        expect(buildOperatorRow(request({ subjectEmails: null })).email).toBeNull()
    })
})
