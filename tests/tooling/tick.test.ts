import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
    DEFAULT_TIMEOUT_SECONDS,
    TICK_PATH,
    TickError,
    parseLoopbackOrigin,
    parseTickArgs,
    secretFilePath,
    summarizeTick,
    tickDidWork,
    tickOnce,
} from '../../packages/tools/src/tick/tick.js'
import { parseDevArgs, resolveDevTick } from '../../packages/tools/src/tick/dev-tick.js'
import {
    MAX_INTERVAL_SECONDS,
    abortableSleep,
    createTicker,
    intervalProblem,
} from '../../packages/tools/src/tick/ticker.js'
import {
    assertNoLiveDevTicker,
    clearStaleMarker,
    liveTickerMarker,
    processStartToken,
    removeTickerMarker,
    tickerMarkerPath,
    writeTickerMarker,
} from '../../packages/tools/src/tick/ticker-marker.js'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * `pnpm tick` and the opt-in dev ticker (`sssb tick` and `sssb dev-tick`, packages/tools/src/tick). The claims worth pinning: a bad
 * command line and a failed tick both exit non-zero (and differently), the dev secret only ever goes to this
 * machine, and the ticker is off unless asked and refuses to run where it must not.
 */
const SSSB = fileURLToPath(new URL('../../packages/tools/bin/sssb.js', import.meta.url))
const TICK = [SSSB, 'tick']
const DEV_TICK = [SSSB, 'dev-tick']
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url))

/**
 * The apps of THIS tree, by directory: `showcase` and `starter` here. Never a literal list.
 */
const APP_DIRS = readdirSync(path.join(REPO_ROOT, 'apps'), { withFileTypes: true })
    .filter(
        (entry) => entry.isDirectory() && existsSync(path.join(REPO_ROOT, 'apps', entry.name, 'playwright.config.ts')),
    )
    .map((entry) => entry.name)

const GOOD_BODY = { ok: true, spawned: 2, failed: 0, deliveries: { delivered: 1, failed: 0, dead: 0 } }

describe('parseTickArgs', () => {
    it('needs a known app, and says which are known', () => {
        expect(() => parseTickArgs([])).toThrow(/which app/)
        expect(() => parseTickArgs(['ladle'])).toThrow(/unknown app "ladle" \(known: showcase, starter\)/)
        expect(() => parseTickArgs(['showcase', 'starter'])).toThrow(/unexpected argument "starter"/)
    })

    it('takes the slot the app declares for itself as a known app, with its own port, and no other custom slot', () => {
        const ledger = { name: 'ledger', default: 3700 }
        expect(parseTickArgs(['ledger'], ledger)).toEqual({
            app: 'ledger',
            origin: expect.stringMatching(/^http:\/\/localhost:\d+$/),
            timeoutMs: DEFAULT_TIMEOUT_SECONDS * 1000,
        })
        const before = process.env.LEDGER_PORT
        process.env.LEDGER_PORT = '3777'
        try {
            expect(parseTickArgs(['ledger'], ledger).origin).toBe('http://localhost:3777')
            expect(parseTickArgs(['ledger', '--url', 'http://127.0.0.1:4000'], ledger).origin).toBe(
                'http://127.0.0.1:4000',
            )
        } finally {
            if (before === undefined) delete process.env.LEDGER_PORT
            else process.env.LEDGER_PORT = before
        }
        expect(() => parseTickArgs(['ledger'])).toThrow(/unknown app "ledger" \(known: showcase, starter\)/)
        expect(() => parseTickArgs(['portal'], ledger)).toThrow(/unknown app "portal" \(known: ledger\)/)
        // A built-in declaration adds no name; the built-ins are known either way.
        expect(() => parseTickArgs(['ledger'], 'starter')).toThrow(/known: showcase, starter\)/)
        // Another app's slot, left in the scripts an app copied from the starter, is refused rather than ticking the
        // starter's port while the app's dev server binds its own.
        expect(() => parseTickArgs(['starter'], ledger)).toThrow(/"starter" is another app's port slot.*"ledger"/)
        expect(() => parseTickArgs(['showcase', '--url', 'http://127.0.0.1:4000'], ledger)).toThrow(
            /"showcase" is another app's port slot/,
        )
        expect(parseTickArgs(['showcase'], 'starter').app).toBe('showcase')
    })

    it('marks a bad command line as usage, which is not the same failure as a tick that failed', () => {
        for (const argv of [[], ['nope'], ['showcase', '--bogus'], ['showcase', '--timeout', '0']]) {
            expect(() => parseTickArgs(argv)).toThrow(TickError)
            try {
                parseTickArgs(argv)
            } catch (error) {
                expect((error as TickError).usage).toBe(true)
            }
        }
    })

    it('defaults the origin to this checkout’s port for the app, and the timeout to a minute', () => {
        const before = { s: process.env.SHOWCASE_PORT, t: process.env.STARTER_PORT }
        process.env.SHOWCASE_PORT = '3210'
        process.env.STARTER_PORT = '3211'
        try {
            expect(parseTickArgs(['showcase'])).toEqual({
                app: 'showcase',
                origin: 'http://localhost:3210',
                timeoutMs: DEFAULT_TIMEOUT_SECONDS * 1000,
            })
            expect(parseTickArgs(['starter']).origin).toBe('http://localhost:3211')
        } finally {
            for (const [key, value] of [
                ['SHOWCASE_PORT', before.s],
                ['STARTER_PORT', before.t],
            ] as const) {
                if (value === undefined) delete process.env[key]
                else process.env[key] = value
            }
        }
    })

    it('takes --url and --timeout in both spellings', () => {
        const spaced = parseTickArgs(['showcase', '--url', 'http://127.0.0.1:4000', '--timeout', '5'])
        const joined = parseTickArgs(['--url=http://127.0.0.1:4000', '--timeout=5', 'showcase'])
        expect(spaced).toEqual({ app: 'showcase', origin: 'http://127.0.0.1:4000', timeoutMs: 5000 })
        expect(joined).toEqual(spaced)
    })

    it('rejects a flag with no value rather than swallowing the next flag', () => {
        expect(() => parseTickArgs(['showcase', '--url'])).toThrow(/--url needs a value/)
        expect(() => parseTickArgs(['showcase', '--url', '--timeout', '5'])).toThrow(/--url needs a value/)
        expect(() => parseTickArgs(['showcase', '--timeout='])).toThrow(/--timeout needs a value/)
        for (const bad of ['soon', '0', '0.0001', '3601', '99999999', '-1']) {
            expect(() => parseTickArgs(['showcase', '--timeout', bad]), bad).toThrow(
                /--timeout must be between 0.1 and 3600/,
            )
        }
    })
})

describe('parseLoopbackOrigin: the dev secret goes to this machine only', () => {
    it('accepts the three loopback spellings over http, and drops any path', () => {
        expect(parseLoopbackOrigin('http://localhost:3000')).toBe('http://localhost:3000')
        expect(parseLoopbackOrigin('http://127.0.0.1:3000/anything')).toBe('http://127.0.0.1:3000')
        expect(parseLoopbackOrigin('http://[::1]:3000')).toBe('http://[::1]:3000')
    })

    it('refuses a remote host, https, a lookalike, and userinfo that hides the real host', () => {
        for (const bad of [
            'https://localhost:3000',
            'http://example.com',
            'http://localhost.example.com',
            'http://localhost@example.com',
            'http://10.0.0.5:3000',
            'localhost:3000',
            '',
        ]) {
            expect(() => parseLoopbackOrigin(bad), bad).toThrow(TickError)
        }
    })
})

describe('summarizeTick', () => {
    it('says what ran, and shows failures without calling the tick failed', () => {
        expect(summarizeTick(GOOD_BODY)).toBe(
            'ticked: 2 job(s) spawned from due schedules, 0 schedule(s) failed; webhook deliveries: 1 delivered, 0 failed, 0 dead',
        )
        expect(summarizeTick({ ok: true })).toContain('0 job(s) spawned')
    })

    it('says what a bounded tick left for the next one, and nothing when it left nothing', () => {
        expect(
            summarizeTick({
                ...GOOD_BODY,
                deferred: 3,
                stoppedBy: 'items',
                deliveries: { delivered: 1, failed: 0, dead: 0, deferred: 0, stoppedBy: null },
            }),
        ).toBe(
            'ticked: 2 job(s) spawned from due schedules, 0 schedule(s) failed; webhook deliveries: 1 delivered, 0 failed, 0 dead; stopped on its bound, left for the next tick: at least 3 schedule(s), 0 delivery(ies)',
        )
        expect(summarizeTick({ ...GOOD_BODY, deferred: 0, stoppedBy: null })).not.toContain('left for the next tick')
    })

    it('says a drain stopped on its window even when it listed nothing to count as left', () => {
        expect(
            summarizeTick({
                ...GOOD_BODY,
                deferred: 0,
                stoppedBy: null,
                deliveries: { delivered: 0, failed: 0, dead: 0, deferred: 0, stoppedBy: 'time' },
            }),
        ).toContain('stopped on its bound, left for the next tick: at least 0 schedule(s), 0 delivery(ies)')
    })

    it('says what the job-retry drain did when the route reports one', () => {
        const body = {
            ...GOOD_BODY,
            deferred: 0,
            stoppedBy: null,
            retries: { started: 2, failed: 1, deferred: 0, stoppedBy: null },
        }
        expect(summarizeTick(body)).toBe(
            'ticked: 2 job(s) spawned from due schedules, 0 schedule(s) failed; job retries: 2 started, 1 failed to start; webhook deliveries: 1 delivered, 0 failed, 0 dead',
        )
        const quiet = { ok: true, spawned: 0, failed: 0, deliveries: { delivered: 0, failed: 0, dead: 0 } }
        expect(tickDidWork({ ...quiet, retries: { started: 1, failed: 0 } })).toBe(true)
        expect(tickDidWork({ ...quiet, retries: { started: 0, failed: 0, stoppedBy: 'time' } })).toBe(true)
        expect(tickDidWork({ ...quiet, retries: { started: 0, failed: 0, stoppedBy: null } })).toBe(false)
    })

    it('knows whether anything moved', () => {
        expect(tickDidWork(GOOD_BODY)).toBe(true)
        expect(tickDidWork({ ok: true, spawned: 0, failed: 0, deliveries: { delivered: 0, failed: 0, dead: 0 } })).toBe(
            false,
        )
        expect(tickDidWork({ ok: true, spawned: 0, failed: 0, deliveries: { delivered: 0, failed: 1, dead: 0 } })).toBe(
            true,
        )
        // A tick its bound stopped before it started anything still speaks: work was left.
        expect(
            tickDidWork({
                ok: true,
                spawned: 0,
                failed: 0,
                stoppedBy: null,
                deliveries: { delivered: 0, failed: 0, dead: 0, deferred: 0, stoppedBy: 'time' },
            }),
        ).toBe(true)
    })
})

describe('secretFilePath', () => {
    it('is where the kit keeps it: APP_DATA_DIR, else .data under the app directory', () => {
        expect(secretFilePath({}, '/apps/x')).toBe(path.join('/apps/x', '.data', 'auth', 'webhook-secret'))
        expect(secretFilePath({ APP_DATA_DIR: '/data' }, '/apps/x')).toBe(path.join('/data', 'auth', 'webhook-secret'))
    })
})

describe('tickOnce', () => {
    const ORIGIN = 'http://localhost:3000'
    const ENDPOINT = `${ORIGIN}${TICK_PATH}`

    function secretFile(contents?: string) {
        const file = path.join(makeTestTmpDir('sssb-tick-'), 'auth', 'webhook-secret')
        if (contents !== undefined) {
            mkdirSync(path.dirname(file), { recursive: true })
            writeFileSync(file, contents)
        }
        return file
    }

    function recorder(answer: (call: number) => Response | Error) {
        const calls: { url: string; method?: string; secret?: string }[] = []
        const fetchImpl = (async (url: string, init: RequestInit) => {
            calls.push({
                url,
                method: init.method,
                secret: (init.headers as Record<string, string>)['x-sssb-webhook-secret'],
            })
            const result = answer(calls.length)
            if (result instanceof Error) throw result
            return result
        }) as unknown as typeof fetch
        return { calls, fetchImpl }
    }

    it('POSTs the route once with the secret in x-sssb-webhook-secret and returns its body', async () => {
        const { calls, fetchImpl } = recorder(() => Response.json(GOOD_BODY))
        const body = await tickOnce({ origin: ORIGIN, timeoutMs: 1000, secretFile: secretFile('s3cret'), fetchImpl })
        expect(body).toEqual(GOOD_BODY)
        expect(calls).toEqual([{ url: ENDPOINT, method: 'POST', secret: 's3cret' }])
    })

    it('with no secret yet, first makes the server create it (a throwaway secret), then ticks with the real one', async () => {
        const file = secretFile()
        const { calls, fetchImpl } = recorder((call) => {
            if (call === 1) {
                mkdirSync(path.dirname(file), { recursive: true })
                writeFileSync(file, 'fresh-secret')
                return Response.json({ error: 'unauthorized' }, { status: 401 })
            }
            return Response.json(GOOD_BODY)
        })
        await tickOnce({ origin: ORIGIN, timeoutMs: 1000, secretFile: file, fetchImpl })
        expect(calls.map((call) => call.secret)).toEqual(['x', 'fresh-secret'])
    })

    it('says so when the server did not create a secret (real mode, or another data dir), and never ticks without one', async () => {
        const { calls, fetchImpl } = recorder(() => Response.json({ error: 'unauthorized' }, { status: 401 }))
        await expect(
            tickOnce({ origin: ORIGIN, timeoutMs: 1000, secretFile: secretFile(), fetchImpl }),
        ).rejects.toThrow(/did not create a dev secret/)
        expect(calls).toHaveLength(1)
    })

    it('fails on a 401 with the real-mode hint', async () => {
        const { fetchImpl } = recorder(() => Response.json({ error: 'unauthorized' }, { status: 401 }))
        await expect(
            tickOnce({ origin: ORIGIN, timeoutMs: 1000, secretFile: secretFile('old'), fetchImpl }),
        ).rejects.toThrow(/answered 401.*WEBHOOK_SECRET/)
    })

    it('fails on a 500 and on a body that is not the tick’s JSON', async () => {
        const secret = secretFile('s')
        const broken = recorder(() => new Response('boom', { status: 500 }))
        await expect(
            tickOnce({ origin: ORIGIN, timeoutMs: 1000, secretFile: secret, fetchImpl: broken.fetchImpl }),
        ).rejects.toThrow(/answered 500: boom/)
        const html = recorder(() => new Response('<html>', { status: 200 }))
        await expect(
            tickOnce({ origin: ORIGIN, timeoutMs: 1000, secretFile: secret, fetchImpl: html.fetchImpl }),
        ).rejects.toThrow(/not the tick's JSON/)
    })

    it('says to start the dev server when nothing is listening, and names a timeout as one', async () => {
        const refused = Object.assign(new TypeError('fetch failed'), {
            cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }),
        })
        const down = recorder(() => refused)
        await expect(
            tickOnce({ origin: ORIGIN, timeoutMs: 1000, secretFile: secretFile('s'), fetchImpl: down.fetchImpl }),
        ).rejects.toThrow(/could not reach .*ECONNREFUSED.*pnpm dev/)
        const slow = recorder(() => Object.assign(new Error('t'), { name: 'TimeoutError' }))
        await expect(
            tickOnce({ origin: ORIGIN, timeoutMs: 1, secretFile: secretFile('s'), fetchImpl: slow.fetchImpl }),
        ).rejects.toThrow(/before the timeout/)
    })
})

// -------------------------------------------------------------------------------------------------------------
// The command itself, end to end against a server that plays the route's part: exit codes are the contract.
// -------------------------------------------------------------------------------------------------------------

interface Hit {
    secret: string | string[] | undefined
}

let server: Server | undefined

afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
    server = undefined
})

/** A stand-in dev server: writes the secret on the first request (as the kit does), then answers `respond`. */
async function listen(dataDir: string, respond: (hit: Hit) => { status: number; body: string }) {
    const hits: Hit[] = []
    const secret = path.join(dataDir, 'auth', 'webhook-secret')
    server = createServer((req: IncomingMessage, res) => {
        if (!existsSync(secret)) {
            mkdirSync(path.dirname(secret), { recursive: true })
            writeFileSync(secret, 'abc123')
        }
        const hit = { secret: req.headers['x-sssb-webhook-secret'] }
        hits.push(hit)
        const answer = req.method === 'POST' && req.url === TICK_PATH ? respond(hit) : { status: 404, body: 'no' }
        res.writeHead(answer.status, { 'content-type': 'application/json' }).end(answer.body)
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    return { port: (server.address() as AddressInfo).port, hits }
}

function run(command: string[], args: string[], env: Record<string, string>) {
    return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
        execFile(
            process.execPath,
            [...command, ...args],
            { cwd: REPO_ROOT, env: { PATH: process.env.PATH ?? '', ...env } as unknown as NodeJS.ProcessEnv },
            (error, out, err) => resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out, err }),
        )
    })
}

describe('sssb tick', () => {
    it('exits 0 and prints what ran when the route answers, having authenticated with the dev secret', async () => {
        const dataDir = makeTestTmpDir('sssb-tick-cli-')
        const { port, hits } = await listen(dataDir, (hit) =>
            hit.secret === 'abc123' ? { status: 200, body: JSON.stringify(GOOD_BODY) } : { status: 401, body: '{}' },
        )
        const result = await run(TICK, ['showcase', '--url', `http://127.0.0.1:${port}`], { APP_DATA_DIR: dataDir })
        expect(result).toMatchObject({ code: 0, err: '' })
        expect(result.out).toContain('2 job(s) spawned')
        expect(hits.map((hit) => hit.secret)).toEqual(['x', 'abc123'])
        expect(readFileSync(path.join(dataDir, 'auth', 'webhook-secret'), 'utf8')).toBe('abc123')
    })

    it('exits 1, with the status in the message, when the route fails', async () => {
        const dataDir = makeTestTmpDir('sssb-tick-cli-')
        const { port } = await listen(dataDir, () => ({ status: 500, body: 'tick exploded' }))
        const result = await run(TICK, ['showcase', '--url', `http://127.0.0.1:${port}`], { APP_DATA_DIR: dataDir })
        expect(result.code).toBe(1)
        expect(result.err).toMatch(/tick: .*answered 500: tick exploded/)
    })

    it('exits 1 when the server rejects the secret', async () => {
        const dataDir = makeTestTmpDir('sssb-tick-cli-')
        const { port } = await listen(dataDir, () => ({ status: 401, body: '{"error":"unauthorized"}' }))
        const result = await run(TICK, ['showcase', '--url', `http://127.0.0.1:${port}`], { APP_DATA_DIR: dataDir })
        expect(result.code).toBe(1)
        expect(result.err).toMatch(/answered 401/)
    })

    it('exits 1 when nothing is listening', async () => {
        const dataDir = makeTestTmpDir('sssb-tick-cli-')
        mkdirSync(path.join(dataDir, 'auth'), { recursive: true })
        writeFileSync(path.join(dataDir, 'auth', 'webhook-secret'), 'abc123')
        // a port that was just free: nothing listens, so the connection is refused (port 9 would be fetch's "bad port")
        const probe = createServer()
        await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
        const { port } = probe.address() as AddressInfo
        await new Promise<void>((resolve) => probe.close(() => resolve()))
        const result = await run(TICK, ['showcase', '--url', `http://127.0.0.1:${port}`], { APP_DATA_DIR: dataDir })
        expect(result.code).toBe(1)
        expect(result.err).toMatch(/could not reach/)
    })

    it('exits 2 and prints usage for a bad command line, and never makes a request', async () => {
        const dataDir = makeTestTmpDir('sssb-tick-cli-')
        const { port, hits } = await listen(dataDir, () => ({ status: 200, body: JSON.stringify(GOOD_BODY) }))
        for (const args of [
            [],
            ['nope'],
            ['showcase', '--url', `https://127.0.0.1:${port}`],
            ['showcase', '--url', 'http://example.com'],
        ]) {
            const result = await run(TICK, args, { APP_DATA_DIR: dataDir })
            expect(result.code, args.join(' ')).toBe(2)
            expect(result.err).toContain('usage: pnpm tick')
        }
        expect(hits).toEqual([])
    })
})

// -------------------------------------------------------------------------------------------------------------
// The opt-in ticker.
// -------------------------------------------------------------------------------------------------------------

describe('resolveDevTick: off unless asked, and not where it must not run', () => {
    it('is off with the variable unset or blank', () => {
        expect(resolveDevTick({})).toEqual({ mode: 'off' })
        expect(resolveDevTick({ DEV_TICK_SECONDS: '' })).toEqual({ mode: 'off' })
        expect(resolveDevTick({ DEV_TICK_SECONDS: '  ' })).toEqual({ mode: 'off' })
    })

    it('is on for a whole number of seconds', () => {
        expect(resolveDevTick({ DEV_TICK_SECONDS: '30' })).toEqual({ mode: 'on', seconds: 30 })
        expect(resolveDevTick({ DEV_TICK_SECONDS: '1' })).toEqual({ mode: 'on', seconds: 1 })
        expect(resolveDevTick({ DEV_TICK_SECONDS: String(MAX_INTERVAL_SECONDS) })).toMatchObject({ mode: 'on' })
    })

    it('is invalid for anything else, rather than quietly off', () => {
        for (const bad of ['0', '-5', '1.5', 'soon', 'true', '30s', String(MAX_INTERVAL_SECONDS + 1), '9999999']) {
            expect(resolveDevTick({ DEV_TICK_SECONDS: bad }), bad).toMatchObject({ mode: 'invalid' })
        }
    })

    it('is refused under the e2e build and the demo build, even when asked', () => {
        expect(resolveDevTick({ DEV_TICK_SECONDS: '30', E2E_BUILD: '1' })).toMatchObject({
            mode: 'refused',
            reason: /E2E_BUILD/,
        })
        expect(resolveDevTick({ DEV_TICK_SECONDS: '30', DEMO_MODE: '1' })).toMatchObject({
            mode: 'refused',
            reason: /DEMO_MODE/,
        })
    })
})

describe('the e2e servers are started with the ticker blanked', () => {
    it('finds at least one app to check', () => {
        expect(APP_DIRS.length).toBeGreaterThan(0)
    })

    it.each(APP_DIRS)('apps/%s/playwright.config.ts', (app) => {
        const config = readFileSync(path.join(REPO_ROOT, 'apps', app, 'playwright.config.ts'), 'utf8')
        expect(config).toMatch(/env:\s*\{[^{}]*\bDEV_TICK_SECONDS:\s*''\s*\}/)
    })

    it.each(APP_DIRS)('apps/%s `dev` goes through the wrapper and has a `tick` script', (app) => {
        const manifest = JSON.parse(readFileSync(path.join(REPO_ROOT, 'apps', app, 'package.json'), 'utf8'))
        const scripts = manifest.scripts
        // The ticker either names no slot, and reads the app's declaration as `sssb port` does (the starter, so that the
        // app the generator writes from it names its slot in its package.json alone), or names the declared one.
        const match = /\bsssb dev-tick (?:(\S+) )?-- next dev --port/.exec(scripts.dev)
        expect(match, scripts.dev).not.toBeNull()
        const key = match?.[1]
        // the server binds the app's declared port service (`sssb port`), which must be the one the ticker is told
        expect(scripts.dev).toContain('--port "$(sssb port)"')
        if (key !== undefined) expect(manifest.sssb?.port).toBe(key)
        expect(scripts.tick).toBe(key === undefined ? 'sssb tick' : `sssb tick ${key}`)
        if (app === 'starter') expect(key).toBeUndefined()
    })
})

describe('createTicker: one object owns start, stop, the interval and whether it is running', () => {
    const idle = { ok: true, spawned: 0, failed: 0, deliveries: { delivered: 0, failed: 0, dead: 0 } }

    /**
     * A ticker whose sleeps and ticks are scripted: each `sleep` waits for `step()` (so a test steps the rounds by
     * hand), and each tick answers from `answers` in turn.
     */
    function scripted(answers: (Record<string, unknown> | Error)[], markerFile?: string) {
        const log: string[] = []
        const waiting: (() => void)[] = []
        const signals: AbortSignal[] = []
        let round = 0
        const ticker = createTicker({
            origin: 'http://localhost:1',
            markerFile,
            log: (line) => log.push(line),
            now: () => new Date('2026-11-17T12:00:00.000Z'),
            sleep: (_ms, signal) =>
                new Promise<void>((resolve) => {
                    waiting.push(resolve)
                    signal.addEventListener(
                        'abort',
                        () => {
                            const at = waiting.indexOf(resolve)
                            if (at >= 0) waiting.splice(at, 1)
                            resolve()
                        },
                        { once: true },
                    )
                }),
            tick: (async ({ signal }: { signal: AbortSignal }) => {
                signals.push(signal)
                const answer = answers[round++]
                if (answer instanceof Error) throw answer
                return answer
            }) as never,
        })
        /** Lets the pending sleep finish, then waits for the loop to reach its next sleep. */
        const step = async () => {
            waiting.shift()?.()
            await new Promise((resolve) => setImmediate(resolve))
        }
        return { ticker, log, step, signals }
    }

    it('is not running until started, and reports its interval and what it has done', async () => {
        const { ticker, step } = scripted([idle, GOOD_BODY])
        expect(ticker.status()).toEqual({ running: false, seconds: null, ticks: 0, lastTickAt: null, lastError: null })
        expect(ticker.start(30)).toMatchObject({ running: true, seconds: 30, ticks: 0 })
        await step()
        await step()
        expect(ticker.status()).toEqual({
            running: true,
            seconds: 30,
            ticks: 2,
            lastTickAt: '2026-11-17T12:00:00.000Z',
            lastError: null,
        })
        await ticker.stop()
        expect(ticker.status()).toMatchObject({ running: false, ticks: 2 })
    })

    it('stays quiet while nothing is due, and speaks when something ran', async () => {
        const { ticker, log, step } = scripted([idle, GOOD_BODY, idle])
        ticker.start(5)
        await step()
        await step()
        await step()
        await ticker.stop()
        expect(log).toEqual([`[tick] ${summarizeTick(GOOD_BODY)}`])
    })

    it('says an unreachable server once, then that it recovered, rather than once per interval', async () => {
        const down = new TickError('could not reach http://localhost:1/api/webhooks/cron (ECONNREFUSED)')
        const { ticker, log, step } = scripted([down, down, down, idle])
        ticker.start(5)
        for (let i = 0; i < 4; i++) await step()
        expect(ticker.status().lastError).toBeNull()
        await ticker.stop()
        expect(log).toEqual([`[tick] ${down.message} (will keep trying every 5s)`, '[tick] ok again'])
    })

    it('start is idempotent while running, and refuses an interval that cannot work', async () => {
        const { ticker } = scripted([])
        ticker.start(5)
        expect(ticker.start(60)).toMatchObject({ running: true, seconds: 5 })
        await ticker.stop()
        for (const bad of [0, -1, 1.5, MAX_INTERVAL_SECONDS + 1, Number.NaN, 2 ** 31]) {
            expect(() => ticker.start(bad), String(bad)).toThrow(RangeError)
        }
        expect(ticker.status().running).toBe(false)
        expect(intervalProblem(30)).toBeNull()
    })

    // ticker.d.ts has always promised stop() a TickerStatus; an adopter's `(await ticker.stop()).running` threw.
    it('stop resolves to the status, running or never started', async () => {
        const { ticker, step } = scripted([idle])
        const never = await ticker.stop()
        expect(never).toEqual({ running: false, seconds: null, ticks: 0, lastTickAt: null, lastError: null })
        ticker.start(5)
        await step()
        const stopped = await ticker.stop()
        expect(stopped).toEqual(ticker.status())
        expect(stopped).toMatchObject({ running: false, seconds: 5, ticks: 1 })
    })

    it('abortableSleep ends when its signal aborts, long before its time', async () => {
        const controller = new AbortController()
        const sleeping = abortableSleep(60_000, controller.signal)
        controller.abort()
        await expect(sleeping).resolves.toBeUndefined()
    })

    it('can be stopped and started again, and stopping when stopped is harmless', async () => {
        const { ticker, step } = scripted([idle, idle])
        await ticker.stop()
        ticker.start(5)
        await step()
        await ticker.stop()
        ticker.start(10)
        await step()
        expect(ticker.status()).toMatchObject({ running: true, seconds: 10, ticks: 1 })
        await ticker.stop()
    })

    it('stop ticks no more, and cancels a tick in flight', async () => {
        const stepped = scripted([idle])
        stepped.ticker.start(5)
        await stepped.step()
        expect(stepped.signals).toHaveLength(1)
        await stepped.ticker.stop()
        await new Promise((resolve) => setImmediate(resolve))
        expect(stepped.signals).toHaveLength(1)

        // a tick that never answers: stop() must still resolve, by aborting the signal it was handed
        let handed: AbortSignal | undefined
        const hang = createTicker({
            origin: 'http://localhost:1',
            // a real (macrotask) pause: an instant one would spin the loop in microtasks if a tick ever failed at once
            sleep: () => new Promise((resolve) => setTimeout(resolve, 5)),
            log: () => {},
            tick: ((options: { signal: AbortSignal }) =>
                new Promise((_resolve, reject) => {
                    handed = options.signal
                    options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
                })) as never,
        })
        hang.start(5)
        await vi.waitFor(() => expect(handed).toBeDefined())
        await Promise.race([
            hang.stop(),
            new Promise((_resolve, reject) => setTimeout(() => reject(new Error('stop() did not resolve')), 2000)),
        ])
        expect(handed?.aborted).toBe(true)
    })

    it('records a live ticker in its marker file while it runs, and removes it on stop', async () => {
        const marker = path.join(makeTestTmpDir('sssb-ticker-'), '.data', 'dev-ticker.json')
        const { ticker } = scripted([], marker)
        expect(liveTickerMarker(marker)).toBeNull()
        ticker.start(30)
        expect(liveTickerMarker(marker)).toMatchObject({ pid: process.pid, seconds: 30 })
        await ticker.stop()
        expect(existsSync(marker)).toBe(false)
    })
})

describe('the ticker marker: what keeps a ticking dev server out of the e2e suite', () => {
    it('is ignored when its process is gone (a SIGKILLed wrapper cannot clean up) and when it is not JSON', () => {
        const file = path.join(makeTestTmpDir('sssb-marker-'), 'dev-ticker.json')
        writeFileSync(file, JSON.stringify({ pid: 2 ** 22 + 12345, seconds: 5, startedAt: 'x' }))
        expect(liveTickerMarker(file)).toBeNull()
        writeFileSync(file, 'not json')
        expect(liveTickerMarker(file)).toBeNull()
        expect(liveTickerMarker(path.join(path.dirname(file), 'absent.json'))).toBeNull()
    })

    it('is live for a running process, and only its owner removes it', () => {
        const file = path.join(makeTestTmpDir('sssb-marker-'), 'dev-ticker.json')
        writeFileSync(file, JSON.stringify({ pid: process.ppid, seconds: 5, startedAt: 'x' }))
        expect(liveTickerMarker(file)).toMatchObject({ pid: process.ppid })
        removeTickerMarker(file)
        expect(existsSync(file)).toBe(true)
        writeTickerMarker(file, 7)
        expect(liveTickerMarker(file)).toMatchObject({ pid: process.pid, seconds: 7 })
        removeTickerMarker(file)
        expect(existsSync(file)).toBe(false)
    })

    // safeinsights/sssb#146: a wrapper killed with SIGKILL leaves its marker, and the OS may give its pid to an
    // unrelated process. The marker carries the start token of the process that wrote it, and a process at that pid with
    // another token is not it. A token comes from the kernel's record of the start, not from the wall clock, so a clock
    // stepped after the process began (a paused guest resuming) cannot make a live marker look stale.
    describe('a pid that was reused', () => {
        const at = (file: string, pid: number, extra: object = {}) =>
            writeFileSync(file, JSON.stringify({ pid, seconds: 5, startedAt: '2026-11-27T10:00:00.000Z', ...extra }))
        const freshFile = () => path.join(makeTestTmpDir('sssb-marker-'), 'dev-ticker.json')
        // A pid that is another process's than this one's, and alive: the test runner's parent.
        const other = process.ppid

        it('is stale, and cleared, when the process at its pid has another start token than the marker names', () => {
            const file = freshFile()
            at(file, other, { startToken: 'linux:boot:100' })
            expect(liveTickerMarker(file, () => 'linux:boot:999')).toBeNull()
            expect(existsSync(file)).toBe(false)
        })

        it('is live when the token is the same, whatever the wall clock says', () => {
            const file = freshFile()
            // the marker is dated a year ago and the process "started" today: only the token counts
            at(file, other, { startedAt: '2025-11-27T10:00:00.000Z', startToken: 'linux:boot:100' })
            expect(liveTickerMarker(file, () => 'linux:boot:100')).toMatchObject({ pid: other })
            expect(existsSync(file)).toBe(true)
        })

        it('is live when it cannot be judged: no token in the marker, none readable now, or tokens of another kind', () => {
            const file = freshFile()
            at(file, other)
            expect(liveTickerMarker(file, () => 'linux:boot:999')).toMatchObject({ pid: other })
            at(file, other, { startToken: null })
            expect(liveTickerMarker(file, () => 'linux:boot:999')).toMatchObject({ pid: other })
            at(file, other, { startToken: 'linux:boot:100' })
            expect(liveTickerMarker(file, () => null)).toMatchObject({ pid: other })
            expect(liveTickerMarker(file, () => 'ps:Fri Nov 27 10:00:00 2026')).toMatchObject({ pid: other })
            expect(existsSync(file)).toBe(true)
        })

        it("never judges its own process's marker, and does not even ask", () => {
            const file = freshFile()
            at(file, process.pid, { startToken: 'linux:boot:100' })
            expect(
                liveTickerMarker(file, () => {
                    throw new Error('asked')
                }),
            ).toMatchObject({ pid: process.pid })
        })

        it('ignores a marker whose process is gone, and leaves its file alone', () => {
            const file = freshFile()
            at(file, 2 ** 22 + 12345, { startToken: 'linux:boot:100' })
            expect(liveTickerMarker(file)).toBeNull()
            expect(existsSync(file)).toBe(true)
        })

        it('does not clear a marker another wrapper wrote between the read and the removal', () => {
            const file = freshFile()
            at(file, other, { startToken: 'linux:boot:100' })
            expect(
                liveTickerMarker(file, () => {
                    // the same pid, a newer marker: only the pid matches, so the removal must look at more
                    at(file, other, { startedAt: new Date().toISOString(), startToken: 'linux:boot:999' })
                    return 'linux:boot:999'
                }),
            ).toBeNull()
            expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ startToken: 'linux:boot:999' })
        })

        // safeinsights/sssb#257: the clearing moves the file aside and judges the copy, so a marker written at any moment
        // of it is never the one removed.
        describe('clearing a stale marker', () => {
            const stale = { pid: 4242, startedAt: '2026-11-27T10:00:00.000Z' }
            const dirOf = (file: string) => readdirSync(path.dirname(file)).sort()

            it('removes the marker it judged, and leaves nothing beside it', () => {
                const file = freshFile()
                at(file, stale.pid, { startedAt: stale.startedAt })
                clearStaleMarker(file, stale)
                expect(dirOf(file)).toEqual([])
            })

            it('does nothing for a marker that is already gone', () => {
                const file = freshFile()
                clearStaleMarker(file, stale)
                expect(dirOf(file)).toEqual([])
            })

            it('leaves a marker written after the move: the name was free, and it is never touched', () => {
                const file = freshFile()
                at(file, stale.pid, { startedAt: stale.startedAt })
                clearStaleMarker(file, stale, {
                    afterClaim: () => at(file, process.ppid, { startedAt: '2026-11-27T11:00:00.000Z' }),
                })
                expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ pid: process.ppid })
                expect(dirOf(file)).toEqual(['dev-ticker.json'])
            })

            it('puts back a newer marker it took by mistake (written between the judgment and the move)', () => {
                const file = freshFile()
                at(file, process.ppid, { startedAt: '2026-11-27T11:00:00.000Z', startToken: 'linux:b:1' })
                clearStaleMarker(file, stale)
                expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
                    pid: process.ppid,
                    startToken: 'linux:b:1',
                })
                expect(dirOf(file)).toEqual(['dev-ticker.json'])
            })

            it('lets a still newer marker, written while it was put back, win over the one it took', () => {
                const file = freshFile()
                at(file, process.ppid, { startedAt: '2026-11-27T11:00:00.000Z' })
                clearStaleMarker(file, stale, {
                    afterClaim: () => at(file, process.pid, { startedAt: '2026-11-27T12:00:00.000Z' }),
                })
                expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ pid: process.pid })
                expect(dirOf(file)).toEqual(['dev-ticker.json'])
            })

            it('leaves no temporary file behind when the marker cannot be written, and says so', () => {
                const file = freshFile()
                // a non-empty directory where the marker should go: the write succeeds, the rename onto it cannot
                mkdirSync(path.join(file, 'in-the-way'), { recursive: true })
                expect(() => writeTickerMarker(file, 5)).toThrow()
                expect(dirOf(file)).toEqual(['dev-ticker.json'])
            })

            it('puts nothing over a marker that is there when it comes to put one back', () => {
                const file = freshFile()
                at(file, process.ppid, { startedAt: '2026-11-27T11:00:00.000Z' })
                clearStaleMarker(file, stale, {
                    afterClaim: () => at(file, process.pid, { startedAt: '2026-11-27T12:00:00.000Z' }),
                })
                expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ pid: process.pid })
            })

            it('does not clear a marker another wrapper wrote between the read and the move, through liveTickerMarker', () => {
                const file = freshFile()
                at(file, other, { startToken: 'linux:boot:100' })
                expect(
                    liveTickerMarker(file, () => {
                        at(file, other, { startedAt: new Date().toISOString(), startToken: 'linux:boot:999' })
                        return 'linux:boot:999'
                    }),
                ).toBeNull()
                expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ startToken: 'linux:boot:999' })
                expect(dirOf(file)).toEqual(['dev-ticker.json'])
            })
        })

        it('writes the token of the process that wrote the marker, and that process is live by it', () => {
            const file = freshFile()
            writeTickerMarker(file, 7)
            const token = processStartToken(process.pid)
            expect(token).toMatch(/^(linux|ps):/)
            expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ pid: process.pid, startToken: token })
            removeTickerMarker(file)
        })

        it('reads a token that one process keeps, another process does not share, and a gone pid does not have', async () => {
            expect(processStartToken(process.pid)).toBe(processStartToken(process.pid))
            expect(processStartToken(2 ** 22 + 12345)).toBeNull()
            // `ps` answers to the second on macOS: let a second pass, so the child is not born in this process's own.
            await new Promise((resolve) => setTimeout(resolve, 1100))
            const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' })
            try {
                await vi.waitFor(() => expect(processStartToken(child.pid as number)).not.toBeNull())
                expect(processStartToken(child.pid as number)).not.toBe(processStartToken(process.pid))
                // a marker its pid's previous owner left, read now that this child has the pid
                const file = freshFile()
                at(file, child.pid as number, {
                    startToken: 'ps:Mon Jan  1 00:00:00 2001',
                    startedAt: '2001-01-01T00:00:00Z',
                })
                const kind = (processStartToken(child.pid as number) as string).split(':', 1)[0]
                at(file, child.pid as number, { startToken: `${kind}:from-a-previous-owner` })
                expect(liveTickerMarker(file)).toBeNull()
                expect(existsSync(file)).toBe(false)
                // ...and the marker the child itself would have written, by its own token
                at(file, child.pid as number, { startToken: processStartToken(child.pid as number) })
                expect(liveTickerMarker(file)).toMatchObject({ pid: child.pid })
            } finally {
                child.kill()
            }
        })
    })

    it('puts the file under APP_DATA_DIR, else .data in the app directory', () => {
        expect(tickerMarkerPath({}, '/apps/x')).toBe(path.join('/apps/x', '.data', 'dev-ticker.json'))
        expect(tickerMarkerPath({ APP_DATA_DIR: '/data' }, '/apps/x')).toBe(path.join('/data', 'dev-ticker.json'))
    })

    it('makes a playwright config refuse to load while a ticker is live, and not otherwise', () => {
        const dataDir = makeTestTmpDir('sssb-marker-')
        expect(() => assertNoLiveDevTicker({ APP_DATA_DIR: dataDir }, '/nowhere')).not.toThrow()
        writeTickerMarker(path.join(dataDir, 'dev-ticker.json'), 30)
        expect(() => assertNoLiveDevTicker({ APP_DATA_DIR: dataDir }, '/nowhere')).toThrow(/a dev ticker is running/)
    })

    it.each(APP_DIRS)(
        'apps/%s/playwright.config.ts really does refuse (the config as Playwright loads it)',
        async (app) => {
            const dataDir = makeTestTmpDir('sssb-marker-pw-')
            const list = () =>
                new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
                    execFile(
                        path.join(REPO_ROOT, 'node_modules/.bin/playwright'),
                        ['test', '--list'],
                        {
                            cwd: path.join(REPO_ROOT, 'apps', app),
                            env: {
                                PATH: process.env.PATH ?? '',
                                APP_DATA_DIR: dataDir,
                            } as unknown as NodeJS.ProcessEnv,
                        },
                        (error, out, err) =>
                            resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out, err }),
                    )
                })
            const without = await list()
            expect(without.err, 'the config loads and lists with no ticker running').not.toContain('dev ticker')
            expect(without.code).toBe(0)
            writeTickerMarker(path.join(dataDir, 'dev-ticker.json'), 30)
            const refused = await list()
            expect(refused.code).not.toBe(0)
            expect(refused.out + refused.err).toContain('a dev ticker is running')
        },
    )
})

describe('sssb dev-tick', () => {
    it('parses `<app> -- <command...>` and rejects anything else', () => {
        expect(parseDevArgs(['showcase', '--', 'next', 'dev', '--port', '3000'])).toEqual({
            app: 'showcase',
            command: ['next', 'dev', '--port', '3000'],
        })
        for (const bad of [[], ['showcase'], ['showcase', 'next', 'dev'], ['nope', '--', 'next'], ['showcase', '--']]) {
            expect(parseDevArgs(bad), bad.join(' ')).toHaveProperty('error')
        }
    })

    it('takes the slot the app declares for itself, and says so in its usage', () => {
        const ledger = { name: 'ledger', default: 3700 }
        expect(parseDevArgs(['ledger', '--', 'next', 'dev'], ledger)).toEqual({
            app: 'ledger',
            command: ['next', 'dev'],
        })
        expect(parseDevArgs(['ledger', '--', 'next', 'dev'])).toHaveProperty('error')
        expect(parseDevArgs(['portal', '--', 'next', 'dev'], ledger)).toHaveProperty('error')
        expect(parseDevArgs(['nope', '--', 'next'], ledger)).toEqual({
            error: "usage: sssb dev-tick <ledger> -- <the dev server's command...>",
        })
    })

    const sleepAndExit = (ms: number) => [
        'showcase',
        '--',
        process.execPath,
        '-e',
        `setTimeout(() => process.exit(7), ${ms})`,
    ]
    const SLEEP_AND_EXIT = sleepAndExit(1600)

    it('is a pass-through when the variable is unset: runs the command, exits with its code, and never calls the route', async () => {
        const dataDir = makeTestTmpDir('sssb-devtick-')
        const { port, hits } = await listen(dataDir, () => ({ status: 200, body: JSON.stringify(GOOD_BODY) }))
        const result = await run(DEV_TICK, SLEEP_AND_EXIT, { APP_DATA_DIR: dataDir, SHOWCASE_PORT: String(port) })
        expect(result.code).toBe(7)
        expect(result.out).not.toContain('[tick]')
        expect(hits).toEqual([])
    })

    it('with DEV_TICK_SECONDS set, ticks while the command runs (marker live), and leaves nothing behind when it exits', async () => {
        const dataDir = makeTestTmpDir('sssb-devtick-')
        const markerFile = path.join(dataDir, 'dev-ticker.json')
        const markerSeenByServer: boolean[] = []
        const { port, hits } = await listen(dataDir, () => {
            markerSeenByServer.push(liveTickerMarker(markerFile) !== null)
            return { status: 200, body: JSON.stringify(GOOD_BODY) }
        })
        const result = await run(DEV_TICK, sleepAndExit(3000), {
            APP_DATA_DIR: dataDir,
            SHOWCASE_PORT: String(port),
            DEV_TICK_SECONDS: '1',
        })
        expect(result.code).toBe(7)
        expect(result.out).toContain(`DEV_TICK_SECONDS=1`)
        expect(result.out).toContain('2 job(s) spawned')
        expect(hits.some((hit) => hit.secret === 'abc123')).toBe(true)
        expect(markerSeenByServer.length).toBeGreaterThan(0)
        expect(markerSeenByServer.every(Boolean), 'the marker is live whenever a tick arrives').toBe(true)
        expect(existsSync(markerFile), 'removed on exit').toBe(false)
    })

    it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
        'passes %s sent to the wrapper alone on to the command, and exits with the command’s code',
        async (signal) => {
            const child = spawn(
                process.execPath,
                [
                    ...DEV_TICK,
                    'showcase',
                    '--',
                    process.execPath,
                    '-e',
                    `process.on('${signal}', () => process.exit(5)); console.log('ready'); setInterval(() => {}, 1000)`,
                ],
                { cwd: REPO_ROOT, env: { PATH: process.env.PATH ?? '' } as unknown as NodeJS.ProcessEnv },
            )
            let out = ''
            child.stdout.on('data', (chunk) => (out += chunk))
            await vi.waitFor(() => expect(out).toContain('ready'), { timeout: 10_000 })
            const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)))
            child.kill(signal)
            expect(await exited).toBe(5)
        },
    )

    it('does not tick under E2E_BUILD or DEMO_MODE, and says why', async () => {
        for (const blocker of ['E2E_BUILD', 'DEMO_MODE']) {
            const dataDir = makeTestTmpDir('sssb-devtick-')
            const { port, hits } = await listen(dataDir, () => ({ status: 200, body: JSON.stringify(GOOD_BODY) }))
            const result = await run(DEV_TICK, SLEEP_AND_EXIT, {
                APP_DATA_DIR: dataDir,
                SHOWCASE_PORT: String(port),
                DEV_TICK_SECONDS: '1',
                [blocker]: '1',
            })
            expect(result.code, blocker).toBe(7)
            expect(result.err).toContain(`ignored while ${blocker} is set`)
            expect(hits, blocker).toEqual([])
            await new Promise<void>((resolve) => server!.close(() => resolve()))
            server = undefined
        }
    })

    it('refuses an invalid interval before starting the command', async () => {
        const result = await run(DEV_TICK, ['showcase', '--', process.execPath, '-e', 'console.log("started")'], {
            DEV_TICK_SECONDS: 'soon',
        })
        expect(result.code).toBe(2)
        expect(result.err).toContain('DEV_TICK_SECONDS must be a whole number of seconds from 1 to 86400')
        expect(result.out).not.toContain('started')
    })
})
