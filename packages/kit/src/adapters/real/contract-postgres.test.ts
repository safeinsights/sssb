import { EventEmitter } from 'node:events'
import { createServer, type Server } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { embeddedServerLog, PORT_TRIES, SERVER_LOG_TAIL, startContractServer } from './contract-postgres'

// A stand-in for embedded-postgres, so no server is started: what it was handed and what the contract server makes of
// its log is all this file looks at. `start` fails after logging, or starts a "server" (an emitter, where
// embedded-postgres keeps its child process) that the test can make exit.
const embedded = vi.hoisted(() => ({
    options: undefined as { onLog?: (message: string) => void } | undefined,
    process: undefined as { emit(event: 'close', code: number | null, signal: string | null): boolean } | undefined,
    stops: 0,
    crashed: false,
    startFails: true,
    startLogs: true,
    /** What a failed start rejects with: an Error, or nothing, as the real `start` does when postgres exits early. */
    startReason: 'error' as 'error' | 'nothing',
    /** `start` binds its port for real, and logs what Postgres logs when it cannot. */
    binds: false,
    /** Every `start` fails to bind. */
    bindFails: false,
    /** How many starts succeed with only one address bound. */
    halfBound: 0,
    /** `start` binds one address and fails on it again, as Postgres does when `localhost` resolves to it twice. */
    duplicate: false,
    /** Every port `start` was asked for. */
    ports: [] as number[],
    /** Every server `start` left running or failed on: what the exit hook would find as its process. */
    servers: [] as { process: unknown }[],
}))
vi.mock('embedded-postgres', () => ({
    default: class {
        process: EventEmitter | undefined
        private port: number
        constructor(options: { onLog?: (message: string) => void; port: number }) {
            embedded.options = options
            this.port = options.port
        }
        initialise() {
            if (embedded.startLogs) for (let n = 1; n <= SERVER_LOG_TAIL + 5; n++) this.log(`line ${n}\n`)
            return Promise.resolve()
        }
        async start() {
            embedded.ports.push(this.port)
            embedded.servers.push(this)
            if (embedded.binds) return this.bind()
            const taken = 'could not bind IPv4 address "127.0.0.1": Address already in use\n'
            if (embedded.bindFails) {
                this.log(`LOG:  ${taken}`)
                return Promise.reject()
            }
            if (embedded.duplicate) {
                this.log('LOG:  listening on IPv4 address "127.0.0.1", port 54329\n')
                this.log(`LOG:  ${taken}`)
            }
            if (embedded.halfBound > 0) {
                embedded.halfBound--
                this.log(`LOG:  ${taken}`)
            }
            if (!embedded.startLogs) return Promise.reject(new Error('cannot find package @embedded-postgres/x'))
            this.log('FATAL:  could not bind IPv4 address\n')
            if (embedded.startFails) {
                if (embedded.startReason === 'nothing') return Promise.reject()
                return Promise.reject(new Error('postgres exited with code 1'))
            }
            this.process = new EventEmitter()
            embedded.process = this.process
            return Promise.resolve()
        }
        private async bind() {
            this.process = new EventEmitter()
            const probe = createServer()
            const bound = await new Promise<boolean>((resolve) => {
                probe.once('error', () => resolve(false))
                probe.listen(this.port, '127.0.0.1', () => probe.close(() => resolve(true)))
            })
            if (bound) return
            this.log('LOG:  could not bind IPv4 address "127.0.0.1": Address already in use\n')
            throw new Error('postgres exited with code 1')
        }
        stop() {
            embedded.stops++
            // A server that already exited never exits again: the real stop would wait for good.
            if (embedded.crashed) return new Promise<void>(() => undefined)
            this.process?.emit('close', 0, null)
            return Promise.resolve()
        }
        private log(message: string) {
            embedded.options?.onLog?.(message)
        }
    },
}))

describe('the embedded server log', () => {
    let log: ReturnType<typeof vi.spyOn>
    let error: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
        log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
        error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        vi.stubEnv('CONTRACT_DATABASE_URL', '')
        vi.stubEnv('SSSB_CONTRACT_PG_LOG', '')
        Object.assign(embedded, {
            startFails: true,
            startLogs: true,
            startReason: 'error',
            stops: 0,
            crashed: false,
            binds: false,
            bindFails: false,
            halfBound: 0,
            duplicate: false,
            ports: [],
            servers: [],
        })
    })
    afterEach(() => {
        vi.unstubAllEnvs()
        vi.restoreAllMocks()
    })

    it('is quiet by default, and keeps the last lines, whole, across the chunks it is handed', () => {
        const server = embeddedServerLog(false, 3)
        server.onLog('one\ntwo\n\n')
        server.onLog('three\nfo')
        expect(server.tail()).toBe('one\ntwo\nthree\nfo')
        server.onLog('ur\nfive\n')
        expect(log).not.toHaveBeenCalled()
        expect(server.tail()).toBe('three\nfour\nfive')
    })

    it('echoes every message when asked to', () => {
        const server = embeddedServerLog(true)
        server.onLog('LOG:  database system is ready to accept connections\n')
        expect(log).toHaveBeenCalledWith('LOG:  database system is ready to accept connections\n')
    })

    it('hands embedded-postgres its own onLog, prints none of it, and puts the tail in the error of a failed start', async () => {
        const failed = await startContractServer('quiet', { port: 54_329 }).catch((error: unknown) => error)
        expect(log).not.toHaveBeenCalled()
        expect(failed).toBeInstanceOf(Error)
        const message = (failed as Error).message
        expect(message).toContain(
            "the contract suite's embedded Postgres (port 54329) did not start (postgres exited with code 1); the last of its log:",
        )
        expect(message).toContain('FATAL:  could not bind IPv4 address')
        expect(message).not.toContain('line 6\n')
        expect(message.split('\n').filter((line) => line.startsWith('line '))).toHaveLength(SERVER_LOG_TAIL - 1)
        expect((failed as Error).cause).toEqual(new Error('postgres exited with code 1'))
    })

    // The real embedded-postgres rejects with nothing when the server exits before it is ready (its `start`).
    it('says the server exited before it was ready, not "undefined", when the start rejects with nothing', async () => {
        embedded.startReason = 'nothing'
        const failed = await startContractServer('exited', { port: 54_329 }).catch((error: unknown) => error)
        const message = (failed as Error).message
        expect(message).toContain(
            "the contract suite's embedded Postgres (port 54329) did not start (it exited before it was ready); the last of its log:",
        )
        expect(message).not.toContain('undefined')
        expect(message).toContain('FATAL:  could not bind IPv4 address')
    })

    it('names the cause of a start that fails before the server logs anything', async () => {
        embedded.startLogs = false
        const failed = await startContractServer('nothing', { port: 54_329 }).catch((error: unknown) => error)
        expect((failed as Error).message).toBe(
            "the contract suite's embedded Postgres (port 54329) did not start (cannot find package @embedded-postgres/x); it logged nothing",
        )
    })

    it('prints the tail when the server exits before the suite stops it, and nothing when the suite stops it', async () => {
        embedded.startFails = false
        const crashing = await startContractServer('crash', { port: 54_329 })
        embedded.crashed = true
        embedded.process?.emit('close', null, 'SIGKILL')
        expect(log).not.toHaveBeenCalled()
        expect(error).toHaveBeenCalledOnce()
        expect(String(error.mock.calls[0]?.[0])).toContain(
            "the contract suite's embedded Postgres (port 54329) exited before the suite stopped it (code null, signal SIGKILL); the last of its log:",
        )
        expect(String(error.mock.calls[0]?.[0])).toContain('FATAL:  could not bind IPv4 address')
        // embedded-postgres's stop is not called on a server already gone, which it would wait on for good.
        await crashing.stop()
        expect(embedded.stops).toBe(0)

        error.mockClear()
        embedded.crashed = false
        const stopped = await startContractServer('stopped', { port: 54_329 })
        await stopped.stop()
        expect(embedded.stops).toBe(1)
        expect(error).not.toHaveBeenCalled()
    })

    it('says nothing of an orderly shutdown the suite did not ask for (a Ctrl-C reaches the server too)', async () => {
        embedded.startFails = false
        const interrupted = await startContractServer('interrupted', { port: 54_329 })
        embedded.crashed = true
        embedded.process?.emit('close', 0, null)
        await interrupted.stop()
        expect(error).not.toHaveBeenCalled()
        expect(embedded.stops).toBe(0)
    })

    it('echoes the server log under SSSB_CONTRACT_PG_LOG=1', async () => {
        vi.stubEnv('SSSB_CONTRACT_PG_LOG', '1')
        await startContractServer('echo', { port: 54_329 }).catch(() => undefined)
        expect(log).toHaveBeenCalledWith('FATAL:  could not bind IPv4 address\n')
    })

    const hold = () =>
        new Promise<{ server: Server; port: number }>((resolve) => {
            const server = createServer()
            server.listen(0, '127.0.0.1', () => {
                const address = server.address()
                resolve({ server, port: typeof address === 'object' && address ? address.port : 0 })
            })
        })

    it('starts on another port, below every ephemeral range, when its own was bound first, and says so', async () => {
        embedded.binds = true
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const { server: holder, port } = await hold()
        try {
            const started = await startContractServer('taken', { port })
            const used = Number(new URL(started.url).port)
            expect(used).not.toBe(port)
            expect(used).toBeLessThan(32_768)
            expect(embedded.ports).toEqual([port, used])
            expect(warn).toHaveBeenCalledExactlyOnceWith(
                `the contract suite's embedded Postgres: port ${port} is taken; trying port ${used} (try 2 of ${PORT_TRIES})`,
            )
            // The server that failed is not one the exit hook waits for.
            expect(embedded.servers[0]!.process).toBeUndefined()
            await started.stop()
        } finally {
            holder.close()
        }
    })

    it('gives up after a bounded number of ports, naming each', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const servers = embedded.ports
        embedded.startReason = 'nothing'
        embedded.bindFails = true
        const failed = await startContractServer('full', { port: 54_329 }).catch((error: unknown) => error)
        expect(servers).toHaveLength(PORT_TRIES)
        expect(new Set(servers).size).toBe(PORT_TRIES)
        expect((failed as Error).message).toContain(
            `found each of ${PORT_TRIES} ports taken (${servers.join(', ')}); the last of its log:`,
        )
        expect(warn).toHaveBeenCalledTimes(PORT_TRIES - 1)
    })

    it('moves off a port Postgres bound on only one of its addresses, stopping the server it started', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        embedded.startFails = false
        embedded.halfBound = 1
        const started = await startContractServer('half', { port: 54_329 })
        expect(embedded.ports).toHaveLength(2)
        expect(embedded.stops).toBe(1)
        expect(warn).toHaveBeenCalledOnce()
        expect(Number(new URL(started.url).port)).toBe(embedded.ports[1])
        await started.stop()
    })

    it('keeps a port whose address Postgres was handed twice, and listens on', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        embedded.startFails = false
        embedded.duplicate = true
        const started = await startContractServer('twice', { port: 54_329 })
        expect(embedded.ports).toEqual([54_329])
        expect(warn).not.toHaveBeenCalled()
        await started.stop()
    })
})
