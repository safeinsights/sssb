import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { judge, reachedBy, targetsOf, verbsOf } from '../../scripts/e2e-reach/engine.mjs'
import { NAMED } from '../../scripts/e2e-reach/named.mjs'
import { makeTestTmpDir } from '../support/tmp-dir'

/** `pnpm e2e:reach` (safeinsights/sssb#1208): what counts as a page or handler, what counts as reaching it, the recorder. */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

describe('verbsOf', () => {
    it.each([
        ['export async function GET(request: Request) {}\nexport const POST = wrap(f)', ['GET', 'POST']],
        ["export { signOutPOST as POST } from '@sssb/kit/x'", ['POST']],
        ["export {\n    simulatorGET as GET,\n    simulatorPOST as POST,\n} from '@sssb/kit/x'", ['GET', 'POST']],
        ["// export function DELETE() {}\nexport const runtime = 'nodejs'\nfunction PUT() {}", []],
    ])('reads %j', (source, verbs) => {
        expect(verbsOf(source)).toEqual(verbs)
    })

    it.each(["export * from '@sssb/kit/x'", 'export const { GET, POST } = handlers', 'export const [GET] = handlers'])(
        'refuses what it does not read, a verb beside it or not: %s',
        (source) => {
            expect(() => verbsOf(`export function PUT() {}\n${source}`)).toThrow('does not read')
        },
    )
})

const targets = targetsOf([
    { file: '[locale]/page.tsx', source: '' },
    { file: '[locale]/(protected)/tickets/[id]/page.tsx', source: '' },
    { file: 'api/tickets/[id]/route.ts', source: 'export function PATCH() {}\nexport function DELETE() {}' },
    { file: 'api/tickets/mine/route.ts', source: 'export function PATCH() {}' },
    { file: 'api/simulator/[...path]/route.ts', source: 'export function GET() {}' },
    { file: 'api/simulator/ticker/route.ts', source: 'export function GET() {}' },
])
const reached = (...lines: string[]) => [...reachedBy(targets, lines)]

describe('targetsOf', () => {
    it('refuses a route file it reads no verb from, rather than count it as nothing to reach', () => {
        expect(() => targetsOf([{ file: 'api/x/route.ts', source: 'export default 1' }])).toThrow('no exported verb')
    })
})

describe('reachedBy', () => {
    it('finds a page through a route group and a dynamic segment', () => {
        expect(reached('GET 200 /en/tickets/abc')).toEqual(['[locale]/(protected)/tickets/[id]/page.tsx'])
    })

    it('counts the most specific file, as Next serves it', () => {
        expect(reached('PATCH 200 /api/tickets/mine')).toEqual(['PATCH api/tickets/mine/route.ts'])
        expect(reached('GET 200 /api/simulator/ticker')).toEqual(['GET api/simulator/ticker/route.ts'])
        expect(reached('GET 200 /api/simulator/people/all')).toEqual(['GET api/simulator/[...path]/route.ts'])
    })

    it('counts a handler that answers 303, as a download does', () => {
        expect(reached('DELETE 303 /api/tickets/1')).toEqual(['DELETE api/tickets/[id]/route.ts'])
    })

    it('counts each verb on its own', () => {
        expect(reached('DELETE 200 /api/tickets/1')).toEqual(['DELETE api/tickets/[id]/route.ts'])
    })

    it.each([
        'GET 307 /en',
        'GET 404 /en/tickets/abc',
        'PATCH 403 /api/tickets/1',
        'PATCH 308 /api/tickets/1',
        'GET 200 /robots.txt',
        'POST 200 /api/tickets/1',
        'GET 200 /',
    ])('does not count %s', (line) => {
        expect(reached(line)).toEqual([])
    })
})

describe('judge', () => {
    it('answers what is unreached and unnamed, and what is named but reached or gone', () => {
        const page = '[locale]/page.tsx'
        const patch = 'PATCH api/tickets/mine/route.ts'
        const answer = judge(targets, new Set(targets.map(({ id }) => id).filter((id) => id !== page)), {
            [patch]: 'reached after all',
            'GET api/gone/route.ts': 'deleted',
        })
        expect(answer).toEqual({ unreached: [page], stale: [patch, 'GET api/gone/route.ts'] })
    })
})

describe('the named ones', () => {
    it.each(Object.entries(NAMED))('%s has the test its reason says covers it', (id, reason) => {
        const [verb, file] = id.split(' ') as [string, string]
        const route = path.join(ROOT, 'apps/showcase/src/app', file)
        expect(verbsOf(readFileSync(route, 'utf8'))).toContain(verb)
        expect(reason).toContain('its route.test.ts')
        expect(existsSync(path.join(path.dirname(route), 'route.test.ts'))).toBe(true)
    })
})

describe('the recorder', () => {
    it('writes each answered request once, without its query, and no prefetch', async () => {
        const dir = path.join(makeTestTmpDir('e2e-reach-'), 'recorded')
        const recorder = pathToFileURL(path.join(ROOT, 'scripts/e2e-reach/record.mjs')).href
        const program = `
            import http from 'node:http'
            const server = http.createServer((request, response) => { response.statusCode = 201; response.end() })
            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
            const ask = (path, headers) => fetch('http://127.0.0.1:' + server.address().port + path, { method: 'POST', headers })
            await ask('/api/x?token=secret'); await ask('/api/x'); await ask('/_next/static/a.js')
            await ask('/en/dashboard', { 'next-router-prefetch': '1' })
            server.close(); server.closeAllConnections()`
        await promisify(execFile)(process.execPath, [`--import=${recorder}`, '--input-type=module', '-e', program], {
            env: { ...process.env, NODE_OPTIONS: '', E2E_REACH_DIR: dir },
        })
        expect(readdirSync(dir).map((file) => readFileSync(path.join(dir, file), 'utf8'))).toEqual([
            'POST 201 /api/x\n',
        ])
    })
})
