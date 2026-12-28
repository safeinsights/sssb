import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

/**
 * The app guide's worked sweep (its jobs topic) is a handler an agent copies, so it is one that runs: the showcase's,
 * tested over the real schema beside it (safeinsights/sssb#1269). The two are the same text, less doc comments and
 * blank lines. So is its tenant-table migration (the data topic), which is the generated app's.
 */
const root = path.resolve(__dirname, '../..')
const read = (file: string) => readFileSync(path.join(root, file), 'utf8')
const HANDLER = 'apps/showcase/src/jobs/close-idle-tickets.ts'
const TOPIC = 'packages/kit/src/guide/jobs.md'
const MIGRATION = 'apps/starter/src/app-config/db/migrations/1001_items.ts'
const DATA_TOPIC = 'packages/kit/src/guide/data.md'

const linesOf = (code: string) =>
    code
        .replace(/^\/\*\*[\s\S]*?\*\/$/gm, '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')

const blocksOf = (topic: string) => [...read(topic).matchAll(/^ *```ts\n([\s\S]*?)^ *```$/gm)].map((match) => match[1]!)

it(`${TOPIC} prints ${HANDLER} as it is`, () => {
    const blocks = blocksOf(TOPIC)
    const sweep = blocks.filter((block) => block.includes('closeIdleTicketsHandler: JobHandler'))
    expect(sweep, `${TOPIC} has one block that defines closeIdleTicketsHandler`).toHaveLength(1)
    expect(linesOf(sweep[0]!), `change ${TOPIC} and ${HANDLER} together`).toEqual(linesOf(read(HANDLER)))
})

// The migration an app copies for a tenant table, which after `sssb remove-items` it has no local copy of
// (safeinsights/sssb#1319): the generated app's, so RLS is enabled AND forced and the policy is the one the checks hold.
it(`${DATA_TOPIC} prints ${MIGRATION} as it is`, () => {
    const printed = blocksOf(DATA_TOPIC).filter((block) => block.includes("createTable('items')"))
    expect(printed, `${DATA_TOPIC} has one block that creates items`).toHaveLength(1)
    expect(linesOf(printed[0]!), `change ${DATA_TOPIC} and ${MIGRATION} together`).toEqual(linesOf(read(MIGRATION)))
})
