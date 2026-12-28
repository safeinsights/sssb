// @vitest-environment node
import { AsyncResource } from 'node:async_hooks'
import { channel } from 'node:diagnostics_channel'
import { EventEmitter } from 'node:events'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Worker } from 'node:worker_threads'
import { Kysely, PostgresDialect, sql, type PostgresPool, type PostgresPoolClient } from 'kysely'
// Next's own record of a request, and the shape of the match it keeps there: a Next that moves either fails here.
import { addRequestMeta } from 'next/dist/server/request-meta'
import type { RouteMatch } from 'next/dist/server/route-matches/route-match'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { timedPool } from '../adapters/real/db'
import { RdsDataDialect, type RdsDataCommand } from '../adapters/real/rds-data-dialect'
import { REQUEST_TIMING_FIELDS, REQUEST_TIMING_FILTER_PATTERN, type RequestTimingLine } from '../core/log-terms'
import { startRequestTiming, stopRequestTiming } from './request-timing'
import { beginTimedCall, measureDatabaseCall, REQUEST_TIMING_HUB } from './request-timing-probe'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

let lines: RequestTimingLine[] = []
let raw: string[] = []
let writeFails = false
const writer = (line: string): void => {
    if (writeFails) throw new Error('the log is gone')
    raw.push(line)
    lines.push(JSON.parse(line) as RequestTimingLine)
}

type Handler = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>
let handler: Handler = (_request, response) => void response.end('ok')
let server: http.Server
let origin: string

beforeAll(async () => {
    startRequestTiming({ write: writer })
    server = http.createServer((request, response) => {
        Promise.resolve(handler(request, response)).catch((error: unknown) => {
            response.statusCode = 500
            response.end(String(error))
        })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
    stopRequestTiming()
    await new Promise<void>((resolve) => server.close(() => resolve()))
})

afterEach(() => {
    lines = []
    raw = []
    writeFails = false
    handler = (_request, response) => void response.end('ok')
})

/** Asks the test server, and answers once its line has been written. */
async function ask(path: string, init?: RequestInit): Promise<RequestTimingLine> {
    const before = lines.length
    const response = await fetch(`${origin}${path}`, init)
    await response.text()
    for (let i = 0; i < 100 && lines.length === before; i++) await sleep(5)
    expect(lines.length).toBe(before + 1)
    return lines[before]!
}

/** Asks the test server while other servers of this process may write lines too: answers the one for `route`. */
async function askFor(path: string, route: string): Promise<RequestTimingLine> {
    await (await fetch(`${origin}${path}`)).text()
    const mine = () => lines.filter((line) => line.route === route)
    for (let i = 0; i < 100 && mine().length === 0; i++) await sleep(5)
    expect(mine()).toHaveLength(1)
    return mine()[0]!
}

/** Records the route Next matched for `request`, as Next does: its definition's `pathname` is the pattern. */
function asNext(request: IncomingMessage, pattern: string): void {
    const definition: Omit<RouteMatch['definition'], 'kind'> = {
        bundlePath: 'app/x',
        filename: 'x.js',
        page: `${pattern}/route`,
        pathname: pattern,
    }
    addRequestMeta(request, 'match', { definition, params: undefined } as RouteMatch)
}

describe('the request-timing line', () => {
    it('writes one JSON line per request, its fields in the order log-terms names them', async () => {
        handler = (request, response) => {
            asNext(request, '/api/items')
            response.end('ok')
        }
        const line = await ask('/api/items')
        expect(Object.keys(line)).toEqual([...REQUEST_TIMING_FIELDS])
        expect(line).toMatchObject({ sssb: 'request-timing', v: 1, route: '/api/items', method: 'GET', status: 200 })
        expect(line.aborted).toBe(false)
        expect(raw[0]).not.toContain('\n')
        expect(REQUEST_TIMING_FILTER_PATTERN).toBe('{ $.sssb = "request-timing" }')
    })

    it('leaves out a freeze that follows the answer', async () => {
        handler = (_request, response) => {
            response.end('ok')
            // What a server function frozen once it has answered does to whatever waits for the next turn.
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150)
        }
        const line = await ask('/')
        expect(line.totalMs).toBeLessThan(100)
        expect(line.aborted).toBe(false)
    })

    it("writes once the answer is handed over, not waiting for the response's close", async () => {
        let closed: (() => void) | undefined
        handler = (_request, response) => {
            const emit = response.emit.bind(response)
            response.emit = ((name: string, ...args: unknown[]) => {
                if (name !== 'close') return emit(name, ...args)
                closed = () => void emit(name, ...args)
                return true
            }) as ServerResponse['emit']
            response.end('ok')
        }
        const line = await ask('/')
        expect(line).toMatchObject({ status: 200, aborted: false })
        await vi.waitFor(() => expect(closed).toBeDefined())
        closed!()
        await sleep(10)
        expect(lines).toHaveLength(1)
    })

    /** Answers `bytes` to a client that reads nothing until `then` is done with it, and answers the one line. */
    async function answerUnread(bytes: number, then: (answer: IncomingMessage) => void): Promise<RequestTimingLine> {
        let ended = false
        handler = (_request, response) => {
            response.end(Buffer.alloc(bytes))
            ended = true
        }
        const before = lines.length
        const request = http.get(`${origin}/`)
        request.on('error', () => undefined)
        const answer = await new Promise<IncomingMessage>((resolve) => request.on('response', resolve))
        await vi.waitFor(() => expect(ended).toBe(true))
        await sleep(20)
        // Too much for the socket to take: nothing is written while bytes still wait in it.
        expect(lines).toHaveLength(before)
        then(answer)
        await vi.waitFor(() => expect(lines.length).toBeGreaterThan(before), 10_000)
        await sleep(20)
        expect(lines).toHaveLength(before + 1)
        return lines[before]!
    }

    const UNREADABLE_AT_ONCE = 64 * 1024 * 1024

    it('says aborted of an answer whose client leaves while bytes of it still wait', async () => {
        const line = await answerUnread(UNREADABLE_AT_ONCE, (answer) => void answer.destroy())
        expect(line.aborted).toBe(true)
    })

    it('writes a slow reader its line once the last bytes have gone', async () => {
        const line = await answerUnread(UNREADABLE_AT_ONCE, (answer) => void answer.resume())
        expect(line.aborted).toBe(false)
        expect(line.totalMs).toBeGreaterThanOrEqual(15)
    })

    it('says aborted of a request whose client leaves before the answer, in one line', async () => {
        let arrived = false
        let answerLate: () => void = () => undefined
        handler = (_request, response) => {
            arrived = true
            answerLate = () => void response.end('too late')
        }
        const request = http.get(`${origin}/`)
        request.on('error', () => undefined)
        await vi.waitFor(() => expect(arrived).toBe(true))
        request.destroy()
        await vi.waitFor(() => expect(lines).toHaveLength(1))
        answerLate()
        await sleep(20)
        expect(lines).toHaveLength(1)
        expect(lines[0]!.aborted).toBe(true)
    })

    it('says aborted of an answer written to a connection the client has just reset', async () => {
        // The client is a thread of its own, so that it can reset the connection while the server is busy: Node has not
        // seen the reset when the answer is written, and only the write itself finds out.
        const flags = new Int32Array(new SharedArrayBuffer(8))
        const client = new Worker(
            `const { connect } = require('node:net')
             const { workerData: { port, flags } } = require('node:worker_threads')
             const socket = connect(port, '127.0.0.1', () => {
                 socket.write('GET / HTTP/1.1\\r\\nhost: x\\r\\n\\r\\n')
                 // Blocks this thread only once the request is on its way.
                 Atomics.wait(flags, 0, 0, 5000)
                 socket.resetAndDestroy()
             })
             // By then the reset has been sent, not merely asked for.
             socket.on('close', () => {
                 Atomics.store(flags, 1, 1)
                 Atomics.notify(flags, 1)
             })`,
            { eval: true, workerData: { port: (server.address() as AddressInfo).port, flags } },
        )
        try {
            handler = (_request, response) => {
                Atomics.store(flags, 0, 1)
                Atomics.notify(flags, 0)
                Atomics.wait(flags, 1, 0, 5000)
                // Long enough for the reset to cross the loopback.
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
                response.end('ok')
            }
            await vi.waitFor(() => expect(lines).toHaveLength(1), 10_000)
            await sleep(20)
            expect(lines).toHaveLength(1)
            expect(lines[0]!.aborted).toBe(true)
        } finally {
            await client.terminate()
        }
    })

    it("tells a page's data from its document, and a prefetch from a click, by Next's headers alone", async () => {
        // The line has read them as the request arrived: what is done to the request's headers later is not its concern.
        handler = (request, response) => {
            delete request.headers['rsc']
            delete request.headers['next-router-prefetch']
            delete request.headers['next-router-segment-prefetch']
            response.end('ok')
        }
        const asked = async (path: string, headers: Record<string, string> = {}) => {
            const line = await ask(path, { headers })
            return [line.rsc, line.prefetch]
        }
        expect(await asked('/')).toEqual([false, false])
        expect(await asked('/?_rsc=1abc2')).toEqual([false, false])
        expect(await asked('/', { rsc: '1' })).toEqual([true, false])
        expect(await asked('/', { rsc: '1', 'next-router-prefetch': '1' })).toEqual([true, true])
        expect(await asked('/', { rsc: '1', 'next-router-segment-prefetch': '/hunter2' })).toEqual([true, true])
        // Not Next's marker, so not an RSC request, and no prefetch without one.
        expect(await asked('/', { rsc: 'hunter2', 'next-router-prefetch': '1' })).toEqual([false, false])
        for (const line of raw) expect(line).not.toContain('hunter2')
    })

    it('names the route by its pattern, never the path or the query string', async () => {
        handler = (request, response) => {
            asNext(request, '/[locale]/items/[id]')
            response.end('ok')
        }
        const line = await ask('/en/items/4f1c9e7a-0000-4000-8000-0000000000aa?token=hunter2&email=ana%40example.com')
        expect(line.route).toBe('/[locale]/items/[id]')
        for (const secret of ['4f1c9e7a', 'hunter2', 'token', 'ana', 'example', '/en/']) {
            expect(raw[0]).not.toContain(secret)
        }
    })

    it('names no route where Next matched none, and still never the path', async () => {
        const line = await ask('/sign-in?returnTo=%2Fprivate')
        expect(line.route).toBeNull()
        expect(raw[0]).not.toContain('sign-in')
        expect(raw[0]).not.toContain('private')
    })

    it('says cold of the routed requests that start before one is answered: a readiness check is neither', async () => {
        stopRequestTiming()
        startRequestTiming({ write: writer })
        // A readiness check of `/`, which the proxy redirects: Next routes it nowhere, so it is neither cold nor warms.
        expect((await ask('/')).cold).toBe(false)
        handler = async (request, response) => {
            asNext(request, '/[locale]')
            await sleep(30)
            response.end('ok')
        }
        // Two requests at once on the fresh process: both started before any routed response closed.
        const both = await Promise.all([
            fetch(`${origin}/en`).then((r) => r.text()),
            fetch(`${origin}/es`).then((r) => r.text()),
        ])
        expect(both).toEqual(['ok', 'ok'])
        for (let i = 0; i < 100 && lines.length < 3; i++) await sleep(5)
        expect(lines.slice(1).map((line) => line.cold)).toEqual([true, true])
        expect((await ask('/en')).cold).toBe(false)
    })

    it('times database calls apart by kind, and their wall time apart from their sum', async () => {
        handler = async (_request, response) => {
            await Promise.all([
                measureDatabaseCall('statement', () => sleep(40)),
                measureDatabaseCall('statement', () => sleep(40)),
            ])
            await measureDatabaseCall('describe', () => sleep(10))
            await measureDatabaseCall('acquire', () => sleep(10))
            response.end('ok')
        }
        const line = await ask('/')
        expect(line).toMatchObject({ dbCalls: 2, dbDescribeCalls: 1, dbAcquires: 1 })
        expect(line.dbMs).toBeGreaterThanOrEqual(78)
        // The two statements overlapped: the wall time counts them once.
        expect(line.dbWallMs).toBeLessThan(line.dbMs + line.dbDescribeMs + line.dbAcquireMs - 30)
        expect(line.dbWallMs).toBeGreaterThanOrEqual(58)
        expect(line.appMs).toBeLessThanOrEqual(line.totalMs - line.dbWallMs + 0.2)
    })

    it('does not count a call made after its request ended, even while another request runs', async () => {
        let ran = false
        let late: Promise<void> | undefined
        handler = async (request, response) => {
            if (request.url === '/first') {
                response.end('ok')
                // Still in the first request's async context, but after its response, and while the second runs.
                late = sleep(30).then(() =>
                    measureDatabaseCall('statement', async () => {
                        ran = true
                    }),
                )
                return
            }
            await sleep(80)
            response.end('ok')
        }
        const first = await ask('/first')
        // The second request is under way, on the same keep-alive connection, when the late call is made.
        const second = await ask('/second')
        await late
        expect(ran).toBe(true)
        expect(first.dbCalls).toBe(0)
        expect(second.dbCalls).toBe(0)
    })

    it("times a node:http call to the end of its response's body, not its headers", async () => {
        const upstream = http.createServer((_request, response) => {
            response.writeHead(200, { 'content-type': 'text/plain' })
            response.write('first part')
            setTimeout(() => response.end('the rest'), 80)
        })
        await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
        const up = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
        try {
            handler = async (request, response) => {
                asNext(request, '/slow')
                await new Promise<void>((resolve, reject) =>
                    http
                        .get(`${up}/slow`, (answer) => {
                            answer.resume()
                            answer.on('end', resolve)
                        })
                        .on('error', reject),
                )
                response.end('ok')
            }
            const line = await askFor('/', '/slow')
            expect(line.otherCalls).toBe(1)
            expect(line.otherMs).toBeGreaterThanOrEqual(75)
            expect(line.appMs).toBeLessThan(line.totalMs - 70)
        } finally {
            await new Promise<void>((resolve) => upstream.close(() => resolve()))
        }
    })

    it('ends a call with an empty body at its headers, though nobody reads the body', async () => {
        const upstream = http.createServer((_request, response) => {
            response.setHeader('content-length', '0')
            response.end()
        })
        await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
        const port = (upstream.address() as AddressInfo).port
        try {
            handler = async (request, response) => {
                asNext(request, '/head')
                await new Promise<void>((resolve, reject) =>
                    http
                        .request({ host: '127.0.0.1', port, method: 'HEAD', path: '/' }, () => resolve())
                        .on('error', reject)
                        .end(),
                )
                // A GET whose caller reads only the status of an empty answer.
                await new Promise<void>((resolve, reject) =>
                    http.get({ host: '127.0.0.1', port, path: '/' }, () => resolve()).on('error', reject),
                )
                await sleep(80)
                response.end('ok')
            }
            const line = await askFor('/', '/head')
            expect(line.otherCalls).toBe(2)
            expect(line.otherMs).toBeLessThan(40)
            expect(line.appMs).toBeGreaterThanOrEqual(75)
        } finally {
            await new Promise<void>((resolve) => upstream.close(() => resolve()))
        }
    })
    it('counts a call still in flight when the response ends up to then, and never after', async () => {
        let settle: () => void = () => undefined
        let call: Promise<void> | undefined
        handler = async (_request, response) => {
            call = measureDatabaseCall('statement', () => new Promise<void>((resolve) => (settle = resolve)))
            await sleep(20)
            response.end('ok')
        }
        const line = await ask('/')
        expect(line.dbCalls).toBe(1)
        expect(line.dbMs).toBeLessThanOrEqual(line.totalMs)
        settle()
        await call
    })

    it("times a pooled connection's calls against the request that makes them, not the one that opened it", async () => {
        // A client whose answers arrive from a "socket" made in the async context of the request that connected it, as
        // a pooled `pg` connection's do.
        class SocketClient {
            readonly #socket = new EventEmitter()
            readonly #scope = new AsyncResource('fake-socket')
            async query(text: string): Promise<{ rows: unknown[]; command: string }> {
                await new Promise<void>((resolve) => {
                    this.#socket.once('data', resolve)
                    setTimeout(
                        () =>
                            this.#scope.runInAsyncScope(() => {
                                // What timing by the answer's context would count: a call made where the answer lands.
                                void measureDatabaseCall('describe', async () => undefined)
                                this.#socket.emit('data')
                            }),
                        15,
                    )
                })
                return { rows: [], command: text.split(' ')[0]!.toUpperCase() }
            }
            release(): void {}
        }
        let client: SocketClient | undefined
        const pool: PostgresPool = {
            options: {},
            async connect() {
                client ??= new SocketClient()
                return client as unknown as PostgresPoolClient
            },
            async end() {},
        }
        const db = new Kysely<Record<string, never>>({ dialect: new PostgresDialect({ pool: timedPool(pool) }) })
        const work = (response: ServerResponse) =>
            db
                .transaction()
                .execute(async (trx) => {
                    await sql`select 1`.execute(trx)
                })
                .then(() => void response.end('ok'))

        handler = (_request, response) => work(response)
        const first = await ask('/')
        handler = (_request, response) => work(response)
        const second = await ask('/')
        // begin, the select, commit: three queries and one acquire, each time, on one client the first request opened.
        expect(first).toMatchObject({ dbCalls: 3, dbAcquires: 1 })
        expect(second).toMatchObject({ dbCalls: 3, dbAcquires: 1 })
        // Every answer lands in the first request's context: counted against it while it ran, and nowhere once it had
        // ended, though the second request's own three calls were answered there too.
        expect(first.dbDescribeCalls).toBe(3)
        expect(second.dbDescribeCalls).toBe(0)
        expect(second.dbMs).toBeGreaterThanOrEqual(40)
        await db.destroy()
    })

    it("times outbound HTTP against the request that made it, from Node's http client and from fetch", async () => {
        const upstream = http.createServer((_request, response) => void setTimeout(() => response.end('up'), 25))
        await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
        const up = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
        // One keep-alive socket for both requests: the second's answer arrives on the socket the first's opened.
        const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
        try {
            const get = () =>
                new Promise<void>((resolve, reject) =>
                    http
                        .get(`${up}/x`, { agent }, (answer) => {
                            answer.resume()
                            answer.on('end', resolve)
                        })
                        .on('error', reject),
                )
            handler = async (request, response) => {
                asNext(request, '/outer')
                await get()
                await (await fetch(`${up}/y`)).text()
                response.end('ok')
            }
            await Promise.all([fetch(`${origin}/`).then((r) => r.text()), fetch(`${origin}/`).then((r) => r.text())])
            const outer = () => lines.filter((line) => line.route === '/outer')
            for (let i = 0; i < 100 && outer().length < 2; i++) await sleep(5)
            const [a, b] = outer()
            if (a === undefined || b === undefined) throw new Error('no line for one of the two requests')
            expect(a).toMatchObject({ otherCalls: 2, idpCalls: 0, storageCalls: 0, dbCalls: 0 })
            expect(b).toMatchObject({ otherCalls: 2, idpCalls: 0, storageCalls: 0, dbCalls: 0 })
            expect(a.otherMs).toBeGreaterThanOrEqual(45)
            expect(a.appMs).toBeLessThan(a.totalMs - 40)
        } finally {
            agent.destroy()
            await new Promise<void>((resolve) => upstream.close(() => resolve()))
        }
    })

    it('reads the bucket from the host: the identity provider, storage, the Data API not at all', async () => {
        const created = channel('undici:request:create')
        const done = channel('undici:request:trailers')
        handler = (_request, response) => {
            const calls = [
                'https://api.clerk.com',
                'https://my-app.clerk.accounts.dev',
                'https://my-bucket.s3.eu-west-2.amazonaws.com',
                'https://s3.amazonaws.com',
                'https://s3-us-west-2.amazonaws.com',
                'https://rds-data.eu-west-2.amazonaws.com',
                'https://secretsmanager.eu-west-2.amazonaws.com',
                'https://api.anthropic.com:443',
                'https://123456789012.cloudfront-kvs.global.api.aws',
                // CloudFront's own API, where a KeyValueStore is made, is not the store.
                'https://cloudfront.amazonaws.com',
            ].map((requestOrigin) => ({ origin: requestOrigin }))
            for (const request of calls) created.publish({ request })
            for (const request of calls) done.publish({ request, trailers: [] })
            response.end('ok')
        }
        expect(await ask('/')).toMatchObject({ idpCalls: 2, storageCalls: 4, otherCalls: 3, dbCalls: 0 })
    })

    it('survives listeners handed what they do not expect, and a log that throws', async () => {
        const uncaught = vi.fn()
        process.on('uncaughtException', uncaught)
        try {
            for (const name of [
                'http.server.request.start',
                'http.client.request.created',
                'http.client.request.start',
                'http.client.response.finish',
                'http.client.request.error',
                'undici:request:create',
                'undici:request:trailers',
                'undici:request:error',
            ]) {
                for (const message of [undefined, null, {}, { request: null }, { request: {}, response: {} }]) {
                    channel(name).publish(message)
                }
            }
            // A start message the line cannot end leaves no request entered in the publisher's context.
            expect(beginTimedCall('db')).toBeUndefined()
            writeFails = true
            const response = await fetch(`${origin}/`)
            expect(await response.text()).toBe('ok')
            await sleep(20)
            writeFails = false
            await sleep(0)
            expect(uncaught).not.toHaveBeenCalled()
            // And the server still answers, with its line.
            expect((await ask('/')).status).toBe(200)
        } finally {
            process.off('uncaughtException', uncaught)
        }
    })

    it('runs a call untimed, exactly once, when the line is not started', async () => {
        stopRequestTiming()
        try {
            let runs = 0
            await expect(measureDatabaseCall('statement', async () => ++runs)).resolves.toBe(1)
            await expect(measureDatabaseCall('statement', () => Promise.reject(new Error('refused')))).rejects.toThrow(
                'refused',
            )
            expect(runs).toBe(1)
        } finally {
            startRequestTiming({ write: writer })
        }
    })

    it('runs a call once, and answers it, when the timing itself throws', async () => {
        const global = globalThis as Record<symbol, unknown>
        const started = global[REQUEST_TIMING_HUB]
        try {
            let runs = 0
            // A hub whose start throws, then one whose end does.
            for (const hub of [
                {
                    begin: () => {
                        throw new Error('no clock')
                    },
                },
                {
                    begin: () => () => {
                        throw new Error('no clock')
                    },
                },
            ]) {
                global[REQUEST_TIMING_HUB] = hub
                await expect(measureDatabaseCall('statement', async () => (++runs, 'answered'))).resolves.toBe(
                    'answered',
                )
                await expect(
                    measureDatabaseCall('statement', () => Promise.reject(new Error('refused'))),
                ).rejects.toThrow('refused')
            }
            expect(runs).toBe(2)
        } finally {
            global[REQUEST_TIMING_HUB] = started
        }
    })

    it("times every Data API call at the dialect, a parameter-type describe's calls apart from the work", async () => {
        const sent: string[] = []
        const send = async (command: RdsDataCommand): Promise<unknown> => {
            await sleep(2)
            // Told apart by name: the SDK is imported only in adapters.
            const name = command.constructor.name
            if (name === 'BeginTransactionCommand') {
                sent.push('begin')
                return { transactionId: 'tx-1' }
            }
            if (name === 'CommitTransactionCommand') {
                sent.push('commit')
                return { transactionStatus: 'Transaction Committed' }
            }
            if (name === 'RollbackTransactionCommand') {
                sent.push('rollback')
                return {}
            }
            const text = 'sql' in command.input ? (command.input.sql ?? '') : ''
            sent.push(text)
            if (text.includes('has_function_privilege'))
                return { records: [[{ booleanValue: true }]], columnMetadata: [] }
            if (text.includes('public.sssb_describe(CAST')) {
                await describes.held
                return { records: [[{ arrayValue: { stringValues: ['integer'] } }]], columnMetadata: [] }
            }
            return { records: [], columnMetadata: [] }
        }
        /** What a describe waits for before it answers, when a test sets it. */
        const describes: { held?: Promise<unknown> } = {}
        const db = new Kysely<Record<string, never>>({
            dialect: new RdsDataDialect({ client: { send }, resourceArn: 'r', secretArn: 's', database: 'd' }),
        })
        const answer = (work: () => Promise<unknown>) => {
            handler = async (_request, response) => {
                await work()
                response.end('ok')
            }
        }
        // Cold, outside a transaction: one call describes the statement.
        answer(() => sql`select ${1} as n`.execute(db))
        expect(await ask('/')).toMatchObject({ dbCalls: 1, dbDescribeCalls: 1, dbAcquires: 0 })
        // Warm: the types are cached, so only the statement.
        expect(await ask('/')).toMatchObject({ dbCalls: 1, dbDescribeCalls: 0 })
        // Cold, inside a transaction: begin, the statement and commit are work, the describe is one call there too.
        answer(() => db.transaction().execute((trx) => sql`select ${2} as m`.execute(trx)))
        const line = await ask('/')
        expect(line).toMatchObject({ dbCalls: 3, dbDescribeCalls: 1 })
        expect(line.dbWallMs).toBeGreaterThanOrEqual(line.dbMs + line.dbDescribeMs - 1)
        expect(sent.filter((text) => text.includes('public.sssb_describe(CAST'))).toHaveLength(2)
        // Two requests at once, new to one statement: one describes it and the other waits for that call, which is
        // the database's time on its line and no call of its own.
        let release!: () => void
        describes.held = new Promise<void>((resolve) => (release = resolve))
        let entered = 0
        answer(() => {
            const work = sql`select ${3} as k`.execute(db)
            // Held for a while after both are waiting on the one describe.
            if (++entered === 2) setTimeout(release, 40)
            return work
        })
        const before = lines.length
        await Promise.all(['/', '/'].map(async (path) => (await fetch(`${origin}${path}`)).text()))
        for (let i = 0; i < 100 && lines.length < before + 2; i++) await sleep(5)
        const [waited, asked] = lines.slice(before).sort((a, b) => a.dbDescribeCalls - b.dbDescribeCalls)
        expect(asked).toMatchObject({ dbCalls: 1, dbDescribeCalls: 1 })
        expect(waited).toMatchObject({ dbCalls: 1, dbDescribeCalls: 0, dbDescribeMs: 0 })
        expect(waited!.dbWallMs).toBeGreaterThan(waited!.dbMs + 20)
        expect(sent.filter((text) => text.includes('public.sssb_describe(CAST'))).toHaveLength(3)
        await db.destroy()
    })
})
