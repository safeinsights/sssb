import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The seam's declaration, set by each test: the fixture's own is a slug (`steward`).
const seam = vi.hoisted(() => ({ staffOrgSlug: undefined as unknown }))
vi.mock('@sssb/app-config/abilities', async (importOriginal) => {
    const original = await importOriginal<typeof import('@sssb/app-config/abilities')>()
    return {
        ...original,
        get staffOrgSlug() {
            return seam.staffOrgSlug
        },
    }
})

import { isOperatorOrg, operatorOrgSlug } from './operator-org'

/** What a session in no team, or an adapter that leaves the field out, may name as its team. */
const NO_TEAM = ['', null, undefined] as const

beforeEach(() => {
    seam.staffOrgSlug = 'steward'
})

describe('the operator team', () => {
    it('is the team the seam names, and no other', () => {
        expect(operatorOrgSlug()).toBe('steward')
        expect(isOperatorOrg('steward')).toBe(true)
        for (const other of ['depot', 'Steward', 'steward ', ...NO_TEAM]) expect(isOperatorOrg(other)).toBe(false)
    })

    it('is no team at all when the seam says null, not even for a session that names none', () => {
        seam.staffOrgSlug = null
        expect(operatorOrgSlug()).toBeNull()
        for (const slug of ['steward', 'depot', 'null', ...NO_TEAM]) expect(isOperatorOrg(slug)).toBe(false)
    })

    it('is refused, never read as "none", when the seam names nothing', () => {
        for (const declared of ['', '  ', undefined, false, 0]) {
            seam.staffOrgSlug = declared
            expect(() => operatorOrgSlug(), String(declared)).toThrow(/set it to null for an app with no operators/)
            for (const slug of NO_TEAM) expect(() => isOperatorOrg(slug)).toThrow(/staffOrgSlug/)
        }
    })
})

// Comparing the seam's value by hand is how `null` would come to match a session whose team is missing.
it('is read from the seam by this module alone', () => {
    const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
    const readers = readdirSync(src, { recursive: true, encoding: 'utf8' })
        .filter((file) => /\.tsx?$/.test(file) && !/\.(test|stories)\.tsx?$/.test(file))
        .filter((file) => {
            // However it imports the seam (by name, as a namespace, with `import()`), it names the export to read it.
            const code = readFileSync(path.join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
            return code.includes('@sssb/app-config/abilities') && /\bstaffOrgSlug\b/.test(code)
        })
    expect(readers).toEqual([path.join('core', 'operator-org.ts')])
})
