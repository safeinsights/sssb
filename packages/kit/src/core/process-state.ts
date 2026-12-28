/**
 * State a server process keeps ONCE, however many copies of the kit it has loaded (safeinsights/sssb#1252). Next's
 * bundler, Turbopack, gives pages and route handlers a module graph each (and the proxy a small one), in a production build and under `next dev`
 * alike, so a `Map` at the top of a module exists twice in one server: each copy pays for what the other already knows,
 * and a notice meant once per process is logged twice. What is kept here is on `globalThis`, under a registered
 * symbol, which every copy finds.
 *
 * What may be kept here is what saves a call, a duplicate row or a repeated log line: a lost entry costs one of those
 * again, and nothing more. It is plain data, or the promise of work under way, one that never rejects and answers
 * nothing. Never:
 * - anything of one request, or a session's own values (that a session was seen, by a hash of its id, may be);
 * - an answer access rests on (the rows `authorize` checks an org id against: ../db/session-org.ts), since any code in
 *   the process can write under a registered symbol;
 * - a port, a class instance, a function, a loaded module, or an error to throw: those belong to the copy that made
 *   them (its `instanceof`, its React `cache`, its database handle), and are wrong in the other;
 * - what is made from the app's own files (its catalogs), which a hot reload must replace.
 *
 * One handle is kept here all the same: the raw `pg` pool (`createServerDb`, ../adapters/real/db.ts, which says why it
 * may be), since two would open twice the connections (safeinsights/sssb#1253). Never the port or the Kysely over it.
 *
 * docs/decisions/2026-12-27-process-wide-state.md, in SSSB's repository, has the inventory.
 */

const PREFIX = 'sssb:'

/**
 * The process's one value under `name`, made by `init` the first time any copy asks. The name ends in a version: a
 * change to the value's shape takes the next one, so a copy that hot reloads never reads the old shape.
 */
export function processState<T extends object>(name: `${string}:v${number}`, init: () => T): T {
    const store = globalThis as { [key: symbol]: unknown }
    return (store[Symbol.for(`${PREFIX}${name}`)] ??= init()) as T
}

/** Forgets everything kept, as a new process starts (tests): a module already loaded keeps the value it was given. */
export function forgetProcessState(): void {
    for (const key of Object.getOwnPropertySymbols(globalThis))
        if (Symbol.keyFor(key)?.startsWith(PREFIX)) delete (globalThis as { [key: symbol]: unknown })[key]
}
