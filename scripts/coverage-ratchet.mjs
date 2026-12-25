#!/usr/bin/env node
// Raises the coverage floor, `coverage.thresholds` in vitest.config.ts (safeinsights/sssb#167), from CI's figures.
//
//   pnpm coverage:ratchet statements=88.70 branches=84.70 functions=87.77 lines=90.72 [--allow-lower]
//
// The figures are the percentages on the summary page of a `checks` run on `main` (its `unit-merge` job), never a local
// run's: another machine covers different lines, so a floor taken from one can fail on CI. They are given by name,
// since the page lists them in another order than this file does. Each threshold becomes its figure less the margin,
// rounded down to one decimal. A threshold that would go down is refused unless `--allow-lower` says it is meant, as
// when the set of files coverage counts grows (safeinsights/sssb#141).
//
// DEPENDENCY-FREE: plain Node, loaded directly.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const CONFIG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'vitest.config.ts')

/** The four metrics, in the order the config lists them. */
export const METRICS = /** @type {const} */ (['statements', 'branches', 'functions', 'lines'])

/** How far under CI's figure a threshold sits, so that a run's small differences do not fail it. */
export const MARGIN = 0.5

const USAGE =
    'usage: pnpm coverage:ratchet statements=<pct> branches=<pct> functions=<pct> lines=<pct> [--allow-lower]\n' +
    'the percentages are from the summary page of a `checks` run on main, never from a local run'

/** @typedef {Record<'statements' | 'branches' | 'functions' | 'lines', number>} Figures */

/**
 * The threshold for a measured percentage: less the margin, rounded down to one decimal. Worked in hundredths, the
 * precision of CI's figures, so that 88.70 gives 88.2 and not the 88.1 that floating point would round down to.
 * @param {number} pct
 */
export function floorFor(pct) {
    return Math.floor((Math.round(pct * 100) - MARGIN * 100) / 10) / 10
}

/**
 * The command line: each metric once as `name=percentage`, in any order, and optionally `--allow-lower`.
 * @param {string[]} argv
 * @returns {{ figures: Figures, allowLower: boolean }}
 */
export function parseArgs(argv) {
    const allowLower = argv.includes('--allow-lower')
    /** @type {Partial<Figures>} */
    const figures = {}
    for (const arg of argv.filter((each) => each !== '--allow-lower')) {
        const [name, value = '', ...rest] = arg.split('=')
        const metric = METRICS.find((each) => each === name)
        const pct = Number(value.replace(/%$/, ''))
        if (!metric || rest.length > 0 || !/^\d+(\.\d+)?%?$/.test(value) || pct < MARGIN || pct > 100) {
            throw new Error(`not a metric and its percentage: ${arg}\n${USAGE}`)
        }
        if (figures[metric] !== undefined) throw new Error(`${metric} is given twice\n${USAGE}`)
        figures[metric] = pct
    }
    const missing = METRICS.filter((metric) => figures[metric] === undefined)
    if (missing.length > 0) throw new Error(`missing ${missing.join(', ')}\n${USAGE}`)
    return { figures: /** @type {Figures} */ (figures), allowLower }
}

const BLOCK = /\bthresholds: \{([^{}]*)\}/

/**
 * The thresholds a Vitest config's text holds. It must hold one block with all four, or nothing is changed.
 * @param {string} config
 * @returns {Figures}
 */
export function readThresholds(config) {
    const block = BLOCK.exec(config)?.[1]
    if (block === undefined) throw new Error('the config has no `thresholds: { … }` block')
    return /** @type {Figures} */ (
        Object.fromEntries(
            METRICS.map((metric) => {
                const value = new RegExp(`\\b${metric}: (\\d+(?:\\.\\d+)?),`).exec(block)?.[1]
                if (value === undefined) throw new Error(`the config's thresholds have no ${metric}`)
                return [metric, Number(value)]
            }),
        )
    )
}

/**
 * The thresholds CI's figures give, and which of them are below the ones in force.
 * @param {Figures} current
 * @param {Figures} figures
 */
export function planRatchet(current, figures) {
    const next = /** @type {Figures} */ (Object.fromEntries(METRICS.map((m) => [m, floorFor(figures[m])])))
    return { next, lowered: METRICS.filter((metric) => next[metric] < current[metric]) }
}

/**
 * The config's text with these thresholds, and nothing else changed.
 * @param {string} config
 * @param {Figures} thresholds
 */
export function writeThresholds(config, thresholds) {
    readThresholds(config)
    return config.replace(BLOCK, (block) =>
        METRICS.reduce(
            (text, metric) =>
                text.replace(new RegExp(`\\b${metric}: \\d+(?:\\.\\d+)?,`), `${metric}: ${thresholds[metric]},`),
            block,
        ),
    )
}

/**
 * @param {string[]} argv
 * @param {{ config?: string, log?: (line: string) => void, error?: (line: string) => void }} [io]
 * @returns {number} the exit code
 */
export function main(argv, io = {}) {
    const file = io.config ?? CONFIG
    const log = io.log ?? ((line) => console.log(line))
    const error = io.error ?? ((line) => console.error(line))
    try {
        const { figures, allowLower } = parseArgs(argv)
        const config = readFileSync(file, 'utf8')
        const current = readThresholds(config)
        const { next, lowered } = planRatchet(current, figures)
        if (lowered.length > 0 && !allowLower) {
            const what = lowered.map((m) => `${m} from ${current[m]} to ${next[m]}`).join(', ')
            error(`refused, nothing written: this would lower ${what}. Pass --allow-lower if that is meant.`)
            return 1
        }
        writeFileSync(file, writeThresholds(config, next))
        for (const metric of METRICS) log(`${metric}: ${current[metric]} -> ${next[metric]}`)
        return 0
    } catch (thrown) {
        error(thrown instanceof Error ? thrown.message : String(thrown))
        return 2
    }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = main(process.argv.slice(2))
}
