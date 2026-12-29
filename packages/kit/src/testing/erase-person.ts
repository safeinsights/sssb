import type { AppContext } from '../core/app-context'
import type { AnyAppPersonalData } from '../core/personal-data'
import type { Account, Membership } from '../ports/auth'
import type { DbPort } from '../ports/db'
import type { StoragePort } from '../ports/storage'
import type { PersonalDataAuth } from '../server-lib/personal-data'
import type { ErasedAccount } from './person-erased'

/**
 * `erasePerson` (`@sssb/kit/testing`, safeinsights/sssb#1271): an app's own test erases a person with it, then asserts
 * with `expectPersonErased` (./person-erased.ts) that nothing of them is left. The two take the same database, tenant and
 * person. The conformance suite's `personal-data` check erases each seed person through the same run (`runErasure`).
 *
 * It is a whole erasure through SSSB's request service (`@sssb/kit/server-lib/personal-data`), as an operator asks for
 * one: the request, then every run until it is `done`, over the app's own inventory
 * (`src/app-config/personal-data.ts`) with its `precheck`, `lock` and `erase` hooks. The clock is moved past the hold, the settle
 * pass and each backoff, never waited on.
 *
 * What it stands in for: the identity provider (a stand-in that knows the people it is given, and deletes nobody real)
 * and storage. Nobody is notified, and no erasure log is kept.
 */

/** The operator each erasure is asked for by. No person of the app's: the service takes an already-authorized actor. */
const OPERATOR = 'sssb-conformance-operator'

/** How many runs an erasure gets before it is given up on. */
const MAX_RUNS = 12

/** A stored object, as {@link memoryStorage} keeps it. */
export interface StoredObject {
    body: Uint8Array
    contentType: string
}

/** An in-memory storage port over `objects`: what a seeder stores, and what an erase hook lists, copies and deletes. */
export function memoryStorage(objects: Map<string, StoredObject>): StoragePort {
    const unavailable = () => Promise.reject(new Error('this storage keeps objects in memory only: it signs no URL'))
    return {
        async put(key, body, contentType) {
            objects.set(key, { body: typeof body === 'string' ? new TextEncoder().encode(body) : body, contentType })
        },
        async get(key) {
            return objects.get(key) ?? null
        },
        getSignedDownloadUrl: unavailable,
        createUploadTarget: unavailable,
        async list(prefix) {
            return [...objects.keys()].filter((key) => key.startsWith(prefix)).sort()
        },
        async delete(keys) {
            for (const key of keys) objects.delete(key)
        },
        async copy(from, to) {
            const object = objects.get(from)
            if (object) objects.set(to, object)
        },
        async head(key) {
            const object = objects.get(key)
            return object
                ? {
                      size: object.body.byteLength,
                      contentType: object.contentType,
                      etag: `"${key}"`,
                      lastModified: new Date(0),
                  }
                : null
        },
    }
}

/** A person the stand-in identity provider holds: their account, in one tenant, and the teams they are in. */
export interface DirectoryPerson {
    readonly account: Account
    readonly tenantSlug: string
    readonly memberships: readonly { readonly orgSlug: string; readonly role: Membership['role'] }[]
}

/**
 * The auth port's personal-data methods over `people`: each found in their own tenant only, by id or by address; removing
 * them from orgs and revoking invitations touches nothing (the list is static); a deleted account is found no more.
 */
export function directoryAuth(people: readonly DirectoryPerson[]): PersonalDataAuth {
    const deleted = new Set<string>()
    const live = (tenantSlug: string) =>
        people.filter((person) => person.tenantSlug === tenantSlug && !deleted.has(person.account.id))
    const byId = (tenantSlug: string, userId: string) => live(tenantSlug).find((p) => p.account.id === userId)
    return {
        async findAccount(tenantSlug, lookup) {
            const found = live(tenantSlug).find(({ account }) =>
                'id' in lookup
                    ? account.id === lookup.id
                    : account.emails.some((email) => email.toLowerCase() === lookup.email.toLowerCase()),
            )
            return found ? found.account : null
        },
        async revokeInvites() {
            return 0
        },
        async removeFromOrgs(tenantSlug, userId, orgSlugs) {
            const person = byId(tenantSlug, userId)
            return person ? person.memberships.filter((m) => orgSlugs.includes(m.orgSlug)).length : 0
        },
        async memberOrgs(tenantSlug, userId, orgSlugs) {
            const person = byId(tenantSlug, userId)
            return person ? orgSlugs.filter((slug) => person.memberships.some((m) => m.orgSlug === slug)) : []
        },
        async deleteAccount(tenantSlug, userId) {
            if (!byId(tenantSlug, userId)) return 'absent'
            deleted.add(userId)
            return 'deleted'
        },
        async listMembers(orgSlug) {
            return people
                .filter((person) => !deleted.has(person.account.id))
                .flatMap(({ account, memberships }) =>
                    memberships
                        .filter((m) => m.orgSlug === orgSlug)
                        .map((m) => ({
                            id: account.id,
                            name: account.name,
                            email: account.emails[0] ?? '',
                            role: m.role,
                            status: 'active' as const,
                        })),
                )
        },
    }
}

/** What an erasure's run is made of, besides the database. */
export interface ErasureParts {
    tenantId: string
    /** The org of the tenant the request is opened from. */
    orgId: string
    personId: string
    auth: PersonalDataAuth
    storage: StoragePort
    inventory: AnyAppPersonalData
    /** Where the hooks get `context.app`; absent, from the app's server seam, as a server does. */
    appContext?: (() => Promise<AppContext | undefined>) | undefined
}

/** How an erasure went. */
export interface ErasureRun {
    /** Each run's outcome, in order. */
    runs: string[]
    /** The request's last state (`done` when the erasure finished), or null when it was never opened. */
    state: string | null
    /** What the service threw, if it did. */
    error: string | null
    /**
     * What the app's `precheck`, `lock` or `erase` hook last threw, if it did: the run keeps only the step's code, and the message
     * is what says why (a nested transaction's refusal, say).
     */
    hookError: string | null
    /** What the database last refused, if it did: a missing grant, say, of which the run keeps only the step's code. */
    databaseError: string | null
    pseudonym: string | null
}

/** An error's message on one line, cut short: for a failure's own line. */
const oneLine = (error: unknown): string =>
    (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 400)

/** `db`, recording in `erasure.databaseError` what a transaction of it threw, then rethrowing. */
const recordingDb = (db: DbPort, erasure: ErasureRun): DbPort => ({
    ...db,
    withTenant: async (tenantId, fn, work) => {
        try {
            return await db.withTenant(tenantId, fn, work)
        } catch (error) {
            erasure.databaseError = oneLine(error)
            throw error
        }
    },
})

/** `inventory`, with its `precheck`, `lock` and `erase` hooks recording what they throw in `erasure.hookError`, then rethrowing. */
function recordingHooks(inventory: AnyAppPersonalData, erasure: ErasureRun): AnyAppPersonalData {
    const recorded =
        <Context, T>(name: string, hook: (context: Context) => Promise<T>) =>
        async (context: Context): Promise<T> => {
            try {
                // Called on the inventory, as the run calls it: a hook written as a method keeps its `this`.
                return await hook.call(inventory, context)
            } catch (error) {
                erasure.hookError = `the ${name} hook threw: ${oneLine(error)}`
                throw error
            }
        }
    return {
        ...inventory,
        ...(inventory.precheck && { precheck: recorded('precheck', inventory.precheck) }),
        ...(inventory.lock && { lock: recorded('lock', inventory.lock) }),
        ...(inventory.erase && { erase: recorded('erase', inventory.erase) }),
    }
}

/** The erasure itself: the request, then its runs with the clock moved to each. It never throws: {@link ErasureRun} says. */
export async function runErasure(port: DbPort, parts: ErasureParts): Promise<ErasureRun> {
    const { requestErasure, runPersonalDataRequest } = await import('../server-lib/personal-data')
    const { getPersonalDataRequest } = await import('../db/personal-data')
    const { tenantId, orgId, personId, auth, storage, inventory, appContext } = parts
    const erasure: ErasureRun = {
        runs: [],
        state: null,
        error: null,
        hookError: null,
        databaseError: null,
        pseudonym: null,
    }
    const db = recordingDb(port, erasure)
    const deps = {
        auth,
        storage,
        // Nobody is notified: this is about what the erasure leaves, not who hears of it.
        notify: null,
        erasureLog: null,
        inventory: recordingHooks(inventory, erasure),
        ...(appContext && { appContext }),
    }
    let now = new Date()
    try {
        const { request } = await requestErasure(
            { ...deps, db },
            { tenantId, orgId, actor: { userId: OPERATOR }, by: 'operator', subjectUserId: personId, now },
        )
        erasure.pseudonym = request.pseudonym
        let current = request
        for (let run = 0; run < MAX_RUNS && current.state !== 'done'; run += 1) {
            // The clock moves to the request's next run (the hold's end, the settle pass, a backoff), never waits.
            const next = current.state === 'held' ? current.holdUntil : current.nextRunAt
            now = new Date(Math.max(now.getTime(), next === null ? 0 : Date.parse(next)) + 1)
            const outcome = await runPersonalDataRequest(db, tenantId, request.id, deps, now)
            const why = 'code' in outcome ? outcome.code : 'reason' in outcome ? outcome.reason : undefined
            erasure.runs.push(why === undefined ? outcome.outcome : `${outcome.outcome} (${why})`)
            const read = await getPersonalDataRequest(db, tenantId, request.id)
            if (!read) break
            current = read
        }
        erasure.state = current.state
    } catch (error) {
        erasure.error = error instanceof Error ? error.message : String(error)
    }
    return erasure
}

/** Runs for a message, a repeated outcome once with its count: `failed (export.read) ×12`. */
export function runsLine(runs: readonly string[]): string {
    const groups: { run: string; count: number }[] = []
    for (const run of runs) {
        const last = groups.at(-1)
        if (last?.run === run) last.count += 1
        else groups.push({ run, count: 1 })
    }
    return groups.map(({ run, count }) => (count === 1 ? run : `${run} ×${count}`)).join(', ')
}

/** How an erasure that did not finish ended, on one line. */
export const unfinished = (erasure: ErasureRun): string =>
    (erasure.error === null ? `ended ${erasure.state ?? 'nowhere'}` : `failed: ${erasure.error}`) +
    (erasure.runs.length > 0 ? ` (runs: ${runsLine(erasure.runs)})` : '') +
    // A hook's own failure may be the database's too, said once.
    (erasure.hookError !== null
        ? `; ${erasure.hookError}`
        : erasure.databaseError !== null
          ? `; the database last said: ${erasure.databaseError}`
          : '')

/** What the app's own erasure hooks are handed. */
export interface ErasePersonOptions {
    /**
     * What the app's `precheck`, `lock` and `erase` hooks are handed as `context.app`: the test's own fakes. Absent, they are handed
     * none: the app's server-only seam, which exports the real one, does not load under Vitest.
     */
    app?: AppContext
    /**
     * The store the `erase` hook is handed (`fakeStorage` from `@sssb/kit/adapters/fake/storage`, say), for a test that puts
     * a file of the person's there first. An empty one in memory unless given.
     */
    storage?: StoragePort
}

/**
 * Erases `person` from the tenant, and answers once the erasure is `done`; one that does not get there throws, with each
 * run's outcome and what a hook of the app's threw. Then assert with `expectPersonErased`, which takes the same three:
 *
 *     const person = { id: 'person-ada', emails: ['ada@example.test'] }
 *     // ... insert a row that names them ...
 *     await erasePerson(fakeDb, tenantId, person)
 *     await expectPersonErased(fakeDb, tenantId, person)
 *
 * The person need not be one of the seed's. Insert the rows that name them first: over none, the assertion proves nothing.
 */
export async function erasePerson(
    db: DbPort,
    tenantId: string,
    person: ErasedAccount,
    { app, storage = memoryStorage(new Map()) }: ErasePersonOptions = {},
): Promise<void> {
    const { tenantOrgs, tenantSlugForId } = await import('../db/personal-data-lookups')
    const { personalData } = await import('@sssb/app-config/personal-data')
    const tenantSlug = await tenantSlugForId(db, tenantId)
    const [org] = tenantSlug === null ? [] : await tenantOrgs(db, tenantId)
    if (tenantSlug === null || !org) throw new Error(`erasePerson: no tenant ${tenantId} with a team in the database`)
    const erasure = await runErasure(db, {
        tenantId,
        orgId: org.id,
        personId: person.id,
        auth: directoryAuth([
            { account: { id: person.id, name: null, emails: [...person.emails] }, tenantSlug, memberships: [] },
        ]),
        storage,
        inventory: personalData,
        appContext: async () => app,
    })
    if (erasure.state !== 'done') throw new Error(`erasePerson: the erasure of ${person.id} ${unfinished(erasure)}`)
}
