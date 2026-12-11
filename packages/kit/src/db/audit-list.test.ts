import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { DbPort } from '../ports/db'
import { AUDIT_LIST_MAX_IDS, listAuditActorIds, listAuditEvents } from './audit-list'
import { auditListScope, type AuditListScope } from './audit-list-scope'

// What the list decides before it reaches a database. Its SQL behaviour (the scope, the filters held on every page,
// the search's OR, the order, the person's own copy left out) is proved in ./audit-list-proofs.ts, which runs on
// pglite, and on real Postgres through node-postgres and through the Data API driver (its emulator in the contract runs).

/** A port that fails the test if anything reaches it. */
const untouched = new Proxy({} as DbPort, {
    get(_, property) {
        throw new Error(`the database was reached (${String(property)})`)
    },
})
const scope = auditListScope({
    tenantId: '00000000-0000-4000-8000-000000000001',
    orgId: '00000000-0000-4000-8000-000000000002',
    orgSlug: 'depot',
    actor: {
        kind: 'person',
        credential: { kind: 'session', id: null },
        userId: 'user-ada',
        role: 'admin',
        restricted: false,
        activeOrgId: 'depot',
        manageAll: false,
    },
})
const first = { after: null, limit: 20 }

describe('listAuditEvents, before any query', () => {
    it('answers a filter that resolved to nothing with an empty page, never with every row', async () => {
        const empty = { rows: [], nextCursor: null }
        await expect(listAuditEvents(untouched, scope, { verbs: [] }, first)).resolves.toEqual(empty)
        await expect(listAuditEvents(untouched, scope, { actorIds: [] }, first)).resolves.toEqual(empty)
        await expect(listAuditEvents(untouched, scope, { search: {} }, first)).resolves.toEqual(empty)
        await expect(
            listAuditEvents(untouched, scope, { search: { verbs: [], actorIds: [], subjects: [] } }, first),
        ).resolves.toEqual(empty)
    })

    it(`refuses a list longer than ${AUDIT_LIST_MAX_IDS} values, naming which, never what`, async () => {
        const long = Array.from({ length: AUDIT_LIST_MAX_IDS + 1 }, (_, index) => `person-${index}`)
        await expect(listAuditEvents(untouched, scope, { actorIds: long }, first)).rejects.toThrow(
            /actorIds holds 201 values, over the 200/,
        )
        await expect(
            listAuditEvents(
                untouched,
                scope,
                { search: { subjects: long.map((id) => ({ type: 'Membership', id })) } },
                first,
            ),
        ).rejects.toThrow(/search\.subjects holds 201/)
        await expect(listAuditEvents(untouched, scope, { actorIds: long }, first)).rejects.not.toThrow(/person-/)
    })

    it('refuses a bound that is not an ISO instant naming its zone, rather than letting the query fail or shift', async () => {
        // All but the first two parse in V8 (`Date.parse`), which the check used to be. Postgres refuses each, reads it in
        // the session's zone, or reads it otherwise than its text (`24:00` is the next day's midnight).
        for (const bound of [
            'yesterday',
            '',
            '1',
            '2021-05-06',
            '2021-05-06T07:08',
            '2021-02-30T00:00:00Z',
            '0000-01-01T00:00:00Z',
            '+010000-01-01T00:00:00Z',
            '2021-05-06T24:00:00Z',
            'May 6, 2021 07:08 UTC',
        ]) {
            await expect(listAuditEvents(untouched, scope, { from: bound }, first)).rejects.toThrow(
                /from is not an ISO 8601 instant with a zone/,
            )
        }
        await expect(listAuditEvents(untouched, scope, { to: '1' }, first)).rejects.toThrow(/to is not an ISO/)
    })

    it('accepts an instant in UTC or at an offset, to the minute or to the microsecond', async () => {
        for (const bound of [
            '2021-05-06T07:08Z',
            '2021-05-06T07:08:09Z',
            '2021-05-06T07:08:09.123456Z',
            '2021-05-06T07:08:09+05:30',
            '2024-02-29T00:00:00-08:00',
        ]) {
            // Past the checks, the query reaches the database: the untouched port is what refuses.
            await expect(listAuditEvents(untouched, scope, { from: bound }, first)).rejects.toThrow(
                /the database was reached/,
            )
        }
    })
})

describe('the scope', () => {
    it('refuses a scope its authorization did not mint, a cast to the type included', async () => {
        const forged = { ...scope } as unknown as AuditListScope
        await expect(listAuditEvents(untouched, forged, {}, first)).rejects.toThrow(/did not mint/)
        await expect(listAuditActorIds(untouched, forged)).rejects.toThrow(/did not mint/)
        // A copy of a minted one is not minted either.
        await expect(listAuditEvents(untouched, { ...scope }, {}, first)).rejects.toThrow(/did not mint/)
    })

    it('is a compile error to build from plain fields', () => {
        // Never run: the compiler is the assertion.
        const unrun = () =>
            // @ts-expect-error -- a plain { tenantId, orgId } is no scope
            listAuditEvents(untouched, { tenantId: 'a', orgId: 'b' }, {}, first)
        expect(typeof unrun).toBe('function')
    })

    it('has no published subpath, and no published module re-exports its minter', () => {
        const kit = path.resolve(__dirname, '../..')
        const manifest = JSON.parse(readFileSync(path.join(kit, 'package.json'), 'utf8')) as {
            exports: Record<string, string>
        }
        const targets = Object.values(manifest.exports)
        expect(targets.some((target) => target.includes('audit-list-scope'))).toBe(false)
        for (const target of targets.filter((t) => t.startsWith('./src/') && /\.tsx?$/.test(t))) {
            const source = readFileSync(path.join(kit, target), 'utf8')
            expect(/export\s*(?:\*|\{[^}]*\})\s*from\s*['"][^'"]*audit-list-scope/.test(source), target).toBe(false)
            expect(/export\s*\{[^}]*\bauditListScope\b/.test(source), target).toBe(false)
        }
    })
})
