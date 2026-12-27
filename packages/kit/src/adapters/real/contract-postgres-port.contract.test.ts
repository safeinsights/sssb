import { createServer, type Server } from 'node:net'
import { sql } from 'kysely'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerTestTmpDirCleanup } from '../../testing/tmp-dir'
import { startContractServer } from './contract-postgres'

/**
 * A taken port, against the real server (safeinsights/sssb#1227): a server of this file's own even where
 * CONTRACT_DATABASE_URL names one. The unit test fakes what Postgres logs; this holds that to the Postgres installed.
 */
registerTestTmpDirCleanup()

const held: Server[] = []
/** Holds `port` (0: any) on `host`, or null where the host has no such address. */
const hold = (host: string, port: number): Promise<number | null> =>
    new Promise((resolve) => {
        const server = createServer()
        server.once('error', () => resolve(null))
        server.listen(port, host, () => {
            held.push(server)
            const address = server.address()
            resolve(typeof address === 'object' && address ? address.port : null)
        })
    })

afterEach(async () => {
    await Promise.all(held.splice(0).map((server) => new Promise((done) => server.close(done))))
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
})

describe('a contract server whose port is taken', () => {
    // Both addresses, Postgres exits; one alone, it starts on the other and would report itself ready.
    it.each([
        ['both of localhost’s addresses', ['127.0.0.1', '::1']],
        ['127.0.0.1 alone', ['127.0.0.1']],
    ])(
        'starts on another port when %s hold it',
        async (_, [first, ...rest]) => {
            vi.stubEnv('CONTRACT_DATABASE_URL', '')
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
            const port = await hold(first!, 0)
            expect(port).not.toBeNull()
            for (const host of rest) await hold(host, port!)

            const server = await startContractServer('sssb-port', { port: port! })
            try {
                const used = Number(new URL(server.url).port)
                expect(used).not.toBe(port)
                expect(used).toBeLessThan(49_152)
                expect(warn).toHaveBeenCalledWith(expect.stringContaining(`port ${port} is taken; trying port ${used}`))
                const admin = server.connectAsSuperuser(server.maintenanceDatabase)
                const { rows } = await sql<{ port: string }>`SELECT current_setting('port') AS port`.execute(admin)
                expect(rows[0]!.port).toBe(String(used))
            } finally {
                await server.stop()
            }
        },
        120_000,
    )
})
