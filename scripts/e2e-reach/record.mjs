// @ts-check
/**
 * Loaded into an e2e server with `NODE_OPTIONS=--import=<this file>`: writes down each request the server answered, as
 * `METHOD status path`, a line each, once, to a file of the process's own under E2E_REACH_DIR (scripts/e2e-reach.mjs
 * reads them; safeinsights/sssb#1208). It watches Node's own HTTP server, so neither the app nor a spec changes.
 *
 * Left out: the query string, which may hold a credential, and a prefetch, which nobody asked to see.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const dir = process.env['E2E_REACH_DIR']
if (dir) {
    const seen = new Set()
    const emit = http.Server.prototype.emit
    /** @this {http.Server} @param {string | symbol} event @param {any[]} args */
    http.Server.prototype.emit = function (event, ...args) {
        if (event === 'request') watch(args[0], args[1])
        return emit.call(this, event, ...args)
    }
    /** @param {http.IncomingMessage} request @param {http.ServerResponse} response */
    const watch = (request, response) => {
        const { method, headers } = request
        const pathname = (request.url ?? '').split('?')[0]
        if (
            headers['next-router-prefetch'] ||
            headers['next-router-segment-prefetch'] ||
            headers['purpose'] === 'prefetch'
        )
            return
        if (!pathname || pathname.startsWith('/_next/')) return
        response.on('finish', () => {
            const line = `${method} ${response.statusCode} ${pathname}\n`
            if (seen.has(line)) return
            if (seen.size === 0) mkdirSync(dir, { recursive: true })
            seen.add(line)
            appendFileSync(path.join(dir, `${process.pid}.log`), line)
        })
    }
}
