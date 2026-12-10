import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The app's rule for whom the people directory records under a fixed org source (`peopleDirectoryRecords` on its
 * abilities seam, safeinsights/sssb#474): found only when the seam exports a function.
 */
const seam = vi.hoisted(() => ({ rule: undefined as unknown }))
vi.mock('@sssb/app-config/abilities', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    get peopleDirectoryRecords() {
        return seam.rule
    },
}))

beforeEach(() => {
    seam.rule = undefined
})

describe("the app's people-directory rule", () => {
    it('is none when the seam exports none, or exports something that is not a function', async () => {
        const { appPeopleDirectoryRule } = await import('./people-directory')
        expect(appPeopleDirectoryRule()).toBeUndefined()
        seam.rule = true
        expect(appPeopleDirectoryRule()).toBeUndefined()
    })

    it('is the function the seam exports', async () => {
        const { appPeopleDirectoryRule } = await import('./people-directory')
        const rule = () => true
        seam.rule = rule
        expect(appPeopleDirectoryRule()).toBe(rule)
    })
})
