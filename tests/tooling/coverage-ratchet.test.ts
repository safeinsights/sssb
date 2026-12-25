import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
    floorFor,
    main,
    parseArgs,
    planRatchet,
    readThresholds,
    writeThresholds,
} from '../../scripts/coverage-ratchet.mjs'
import { makeTestTmpDir } from '../support/tmp-dir'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const CURRENT = { statements: 88.2, branches: 84.2, functions: 87.2, lines: 90.2 }
const CONFIG = `export default {
    coverage: {
        thresholds: {
            statements: 88.2,
            branches: 84.2,
            functions: 87.2,
            lines: 90.2,
        },
        lines: 1,
    },
}
`
const args = (statements: string, branches: string, functions: string, lines: string) => [
    `statements=${statements}`,
    `branches=${branches}`,
    `functions=${functions}`,
    `lines=${lines}`,
]

describe('the coverage ratchet (safeinsights/sssb#167)', () => {
    it('sets each threshold half a point under CI’s figure, rounded down to one decimal', () => {
        expect([88.7, 84.7, 87.77, 90.72, 100].map(floorFor)).toEqual([88.2, 84.2, 87.2, 90.2, 99.5])
        expect(floorFor(88.69)).toBe(88.1)
    })

    it('takes the four figures by name, in any order, with or without a percent sign', () => {
        expect(parseArgs(['lines=90.72%', 'branches=84.70', 'functions=87.77', 'statements=88.70'])).toEqual({
            figures: { statements: 88.7, branches: 84.7, functions: 87.77, lines: 90.72 },
            allowLower: false,
        })
        expect(parseArgs([...args('1', '2', '3', '4'), '--allow-lower']).allowLower).toBe(true)
    })

    it.each([
        ['a figure missing', args('90', '90', '90', '90').slice(1), 'missing statements'],
        ['a figure twice', [...args('90', '90', '90', '90'), 'lines=91'], 'lines is given twice'],
        ['no name', ['90', '90', '90', '90'], 'not a metric'],
        ['over 100', args('101', '90', '90', '90'), 'not a metric'],
        ['not a number', args('', '90', '90', '90'), 'not a metric'],
        ['an unknown flag', [...args('90', '90', '90', '90'), '--force'], 'not a metric'],
    ])('refuses %s', (_name, argv, message) => {
        expect(() => parseArgs(argv)).toThrow(message)
    })

    it('names the thresholds that would go down', () => {
        const plan = planRatchet(CURRENT, { statements: 95, branches: 80, functions: 87.7, lines: 90 })
        expect(plan.next).toEqual({ statements: 94.5, branches: 79.5, functions: 87.2, lines: 89.5 })
        expect(plan.lowered).toEqual(['branches', 'lines'])
    })

    it('rewrites the thresholds block and nothing else', () => {
        const next = { statements: 89, branches: 85.1, functions: 88, lines: 91.3 }
        const written = writeThresholds(CONFIG, next)
        expect(readThresholds(written)).toEqual(next)
        expect(written).toContain('        lines: 1,')
        expect(writeThresholds(written, CURRENT)).toBe(CONFIG)
        expect(() => readThresholds('coverage: {}')).toThrow('no `thresholds')
    })

    it('writes a raise, and refuses to lower without --allow-lower, writing nothing', () => {
        const config = path.join(makeTestTmpDir('coverage-ratchet-'), 'vitest.config.ts')
        writeFileSync(config, CONFIG)
        const said: string[] = []
        const io = { config, log: () => {}, error: (line: string) => said.push(line) }
        const lower = args('95', '95', '95', '90')
        expect(main(lower, io)).toBe(1)
        expect(said.join()).toContain('lines from 90.2 to 89.5')
        expect(readFileSync(config, 'utf8')).toBe(CONFIG)
        expect(main([...lower, '--allow-lower'], io)).toBe(0)
        expect(readThresholds(readFileSync(config, 'utf8')).lines).toBe(89.5)
    })

    // The script edits the real config by its shape, so the config must keep it; and `autoUpdate` would have any local
    // run with coverage rewrite the floor from that machine's figures.
    it('can read the floor the root Vitest config holds, which nothing raises by itself', () => {
        const config = readFileSync(path.join(ROOT, 'vitest.config.ts'), 'utf8')
        expect(Object.values(readThresholds(config)).every((pct) => pct > 0 && pct <= 100)).toBe(true)
        expect(config).not.toMatch(/\bautoUpdate\s*:/)
    })
})
