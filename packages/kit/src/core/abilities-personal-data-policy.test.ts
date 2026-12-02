import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { PersonalDataPolicy } from './personal-data'
import { type AbilityActor, defineAbilitiesFor } from './abilities'

// The app's personal-data policy decides whether a person may erase themselves or ask for a copy; an operator's
// powers do not depend on it. The fixture's registration is replaced for this file alone, with a policy each test sets.
const policy = vi.hoisted(() => ({
    current: { selfErase: 'request', holdDays: 3, notifyDuringHold: 'team-admins', selfExport: true } as {
        selfErase: string
        holdDays: number
        notifyDuringHold: string
        selfExport: boolean
    },
}))
vi.mock('@sssb/app-config/personal-data', async (importOriginal) => {
    const original = await importOriginal<{ personalData: object }>()
    return {
        ...original,
        personalData: {
            ...original.personalData,
            get policy() {
                return policy.current
            },
        },
    }
})

const person: AbilityActor = {
    credential: { kind: 'session', id: null },
    userId: 'user-1',
    role: 'member',
    restricted: false,
    activeOrgId: 'org-a',
    manageAll: false,
}
const operator: AbilityActor = { ...person, credential: { kind: 'session', id: null }, manageAll: true }
const self = { type: 'User', ownerId: 'user-1' } as const

const set = (changes: Partial<PersonalDataPolicy>) => {
    policy.current = { ...policy.current, ...changes }
}

describe("the app's personal-data policy", () => {
    beforeEach(() => set({ selfErase: 'request', selfExport: true }))

    test("`selfErase: 'none'` leaves erasure to the operators; 'request' and 'immediate' let the person ask", () => {
        for (const selfErase of ['immediate', 'request'] as const) {
            set({ selfErase })
            expect(defineAbilitiesFor(person).can('erase', self), selfErase).toBe(true)
        }
        set({ selfErase: 'none' })
        expect(defineAbilitiesFor(person).can('erase', self)).toBe(false)
        expect(defineAbilitiesFor(operator).can('erase', { type: 'User', ownerId: 'user-2' })).toBe(true)
    })

    test('`selfExport: false` leaves a copy to the operators', () => {
        set({ selfExport: false })
        expect(defineAbilitiesFor(person).can('export', self)).toBe(false)
        expect(defineAbilitiesFor(operator).can('export', { type: 'User', ownerId: 'user-2' })).toBe(true)
        set({ selfExport: true })
        expect(defineAbilitiesFor(person).can('export', self)).toBe(true)
    })

    test('is read when the rule runs, not when the module loads', () => {
        const ability = defineAbilitiesFor(person)
        expect(ability.can('erase', self)).toBe(true)
        set({ selfErase: 'none' })
        expect(ability.can('erase', self)).toBe(false)
    })

    test('never touches updating oneself', () => {
        set({ selfErase: 'none', selfExport: false })
        expect(defineAbilitiesFor(person).can('update', self)).toBe(true)
    })
})
