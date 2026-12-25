import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { takeOut, verdict } from '../../scripts/drills/engine.mjs'
import { type Drill, DRILLS } from '../../scripts/drills/list.mjs'

/**
 * `pnpm drill`'s list and its judgement (safeinsights/sssb#1205). The drills themselves are CI's `safeguard-drills`; here
 * the list is held to the tree on every pull request, so a refactor that moves a safeguard updates its drill.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8')

describe('the drills', () => {
    it('have ids of their own', () => {
        expect(new Set(DRILLS.map((drill) => drill.id)).size).toBe(DRILLS.length)
    })

    it.each(DRILLS)('$id: its text stands once in $file, and it names a test', (drill) => {
        expect(takeOut(drill, read(drill.file))).not.toBe(read(drill.file))
        expect(existsSync(path.join(ROOT, drill.test))).toBe(true)
        // An empty name is part of every test's, so any failure at all would pass for noticing.
        expect(drill.fails.length).toBeGreaterThan(10)
        expect(drill.suite === 'contract').toBe(drill.test.endsWith('.contract.test.ts'))
    })
})

const drill: Drill = {
    id: 'probe',
    file: 'a.ts',
    take: 'guard()',
    leave: '$&',
    suite: 'unit',
    project: 'kit',
    test: 'a.test.ts',
    fails: 'refuses a stranger',
}
const report = (...tests: [string, string][]) => ({
    testResults: [{ assertionResults: tests.map(([fullName, status]) => ({ fullName, status })) }],
})

describe('takeOut', () => {
    it('leaves what the drill says, as text', () => {
        expect(takeOut(drill, 'a; guard(); b')).toBe('a; $&; b')
    })

    it.each(['a', 'guard(); guard()'])('refuses a text that does not stand exactly once: %s', (source) => {
        expect(() => takeOut(drill, source)).toThrow(/not once.*scripts\/drills\/list\.mjs/s)
    })
})

describe('verdict', () => {
    it('is noticed only when the named test failed', () => {
        const failed = report(['door refuses a stranger', 'failed'], ['door opens', 'passed'])
        expect(verdict(drill, { report: failed, loaded: true })).toEqual({ caught: true, why: '' })
    })

    it.each([
        ['every test passed', report(['door refuses a stranger', 'passed']), true, 'all 1 tests passed without it'],
        ['another test failed', report(['door opens', 'failed']), true, 'other tests failed'],
        ['no test ran', report(), true, 'no test ran'],
        ['there is no report', null, true, 'no report'],
        ['the file never loaded', report(['door refuses a stranger', 'failed']), false, 'never loaded a.ts'],
    ])('is missed when %s', (_, given, loaded, why) => {
        const answer = verdict(drill, { report: given, loaded })
        expect(answer.caught).toBe(false)
        expect(answer.why).toContain(why)
    })
})
