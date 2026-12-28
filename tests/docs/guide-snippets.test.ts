import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

/**
 * The app guide's worked sweep (its jobs topic) is a handler an agent copies, so it is one that runs: the showcase's,
 * tested over the real schema beside it (safeinsights/sssb#1269). The two are the same text, less doc comments and
 * blank lines.
 */
const root = path.resolve(__dirname, '../..')
const read = (file: string) => readFileSync(path.join(root, file), 'utf8')
const HANDLER = 'apps/showcase/src/jobs/close-idle-tickets.ts'
const TOPIC = 'packages/kit/src/guide/jobs.md'

const linesOf = (code: string) =>
    code
        .replace(/^\/\*\*[\s\S]*?\*\/$/gm, '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')

it(`${TOPIC} prints ${HANDLER} as it is`, () => {
    const blocks = [...read(TOPIC).matchAll(/^ *```ts\n([\s\S]*?)^ *```$/gm)].map((match) => match[1]!)
    const sweep = blocks.filter((block) => block.includes('closeIdleTicketsHandler: JobHandler'))
    expect(sweep, `${TOPIC} has one block that defines closeIdleTicketsHandler`).toHaveLength(1)
    expect(linesOf(sweep[0]!), `change ${TOPIC} and ${HANDLER} together`).toEqual(linesOf(read(HANDLER)))
})
