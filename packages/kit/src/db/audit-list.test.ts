import { describe, expect, it } from 'vitest'
import type { DbPort } from '../ports/db'
import { AUDIT_LIST_MAX_IDS, listAuditEvents } from './audit-list'
import { auditListScope } from './audit-list-scope'

// What the list decides before it reaches a database. Its SQL behaviour (the scope, the filters held on every page,
// the search's OR, the order, the person's own copy left out) is proved on pglite and on real Postgres, through both
// drivers, in ./audit-list-proofs.ts.

/** A port that fails the test if anything reaches it. */
const untouched = new Proxy({} as DbPort, {
    get(_, property) {
        throw new Error(`the database was reached (${String(property)})`)
    },
})
const scope = auditListScope({
    tenantId: '00000000-0000-4000-8000-000000000001',
    orgId: '00000000-0000-4000-8000-000000000002',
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

    it('refuses a bound that is not an instant, rather than letting the query fail on a cast', async () => {
        await expect(listAuditEvents(untouched, scope, { from: 'yesterday' }, first)).rejects.toThrow(
            /from is not an instant/,
        )
        await expect(listAuditEvents(untouched, scope, { to: '' }, first)).rejects.toThrow(/to is not an instant/)
    })
})
