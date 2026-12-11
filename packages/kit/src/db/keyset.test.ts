import { describe, expect, expectTypeOf, it } from 'vitest'
import { encodeKeysetCursor } from '../core/keyset'
import type { SelectQueryBuilder, Transaction } from 'kysely'
import type { DbPort } from '../ports/db'
import {
    keysetPage,
    parseDbKeysetCursor,
    type KeysetOrderColumn,
    type KeysetPagedTableName,
    type KeysetTableName,
} from './keyset'
import type { DB } from './schema'

// Compile-time only: `tsc` (the root program covers this file) is the assertion, and nothing here
// touches a database. The SQL behaviour of `orderBy` is proven where a real engine is — the app half
// of the composed RLS suite (packages/kit/test-fixture/app-config/db/rls-proofs.ts), on pglite and Postgres.
describe('KeysetOrderColumn', () => {
    it('admits a table’s NOT NULL columns, and only those', () => {
        type DocketOrder = KeysetOrderColumn<'dockets'>
        expectTypeOf<'created_at'>().toExtend<DocketOrder>()
        expectTypeOf<'last_touched_at'>().toExtend<DocketOrder>()
        // `due_on` is nullable: a NULL key makes the row-value comparison never true, so it is refused.
        expectTypeOf<'due_on'>().not.toExtend<DocketOrder>()
        // Not a column of this table (it belongs to `jobs`).
        expectTypeOf<'result_key'>().not.toExtend<DocketOrder>()
        expectTypeOf<'no_such_column'>().not.toExtend<DocketOrder>()
    })

    it('is the type of keysetPage’s trailing, optional parameter', () => {
        expectTypeOf(keysetPage<'dockets', { id: string }>)
            .parameter(3)
            .toEqualTypeOf<KeysetOrderColumn<'dockets'> | undefined>()
    })
})

// A table with no `created_at` (`audit_events`, ordered by `at`) is pageable only with an explicit `orderBy`
// (safeinsights/sssb#473). Before, it was not a pageable table at all, and an app paging its audit trail needed a cast.
describe('keysetPage over a table with no created_at', () => {
    it('admits the table’s NOT NULL timestamp as its order, and only its NOT NULL columns', () => {
        type AuditOrder = KeysetOrderColumn<'audit_events'>
        expectTypeOf<'at'>().toExtend<AuditOrder>()
        // Nullable: refused, as for any table.
        expectTypeOf<'subject_id'>().not.toExtend<AuditOrder>()
        // Not a column of this table.
        expectTypeOf<'created_at'>().not.toExtend<AuditOrder>()
        expectTypeOf<'audit_events'>().toExtend<KeysetPagedTableName>()
        expectTypeOf<'audit_events'>().not.toExtend<KeysetTableName>()
    })

    it('requires orderBy at the call, and still lets a created_at table leave it out', () => {
        // Never run: the compiler is the assertion.
        const unrun = (
            db: DbPort,
            audit: (trx: Transaction<DB>) => SelectQueryBuilder<DB, 'audit_events', { id: string }>,
            dockets: (trx: Transaction<DB>) => SelectQueryBuilder<DB, 'dockets', { id: string }>,
        ) => {
            const request = { tenantId: '', after: null, limit: 1 }
            // @ts-expect-error -- audit_events has no created_at for the pager to default to
            void keysetPage(db, request, audit)
            // @ts-expect-error -- a nullable column is no order, on this table as on any
            void keysetPage(db, request, audit, 'subject_id')
            void keysetPage(db, request, audit, 'at')
            void keysetPage(db, request, dockets)
            void keysetPage(db, request, dockets, 'last_touched_at')
            // An inline arrow with no orderBy, the shape every existing caller has, still infers its table.
            void keysetPage(db, request, (trx) => trx.selectFrom('dockets').select('id'))
        }
        expect(typeof unrun).toBe('function')
    })
})

describe('parseDbKeysetCursor', () => {
    const id = '00000000-0000-4000-8000-000000000000'

    it('accepts a cursor whose instant Postgres can hold', () => {
        expect(parseDbKeysetCursor(encodeKeysetCursor({ at: '2026-01-01T00:00:00Z', id })).kind).toBe('after')
        expect(parseDbKeysetCursor(encodeKeysetCursor({ at: '0001-01-01T00:00:00Z', id })).kind).toBe('after')
    })

    it('refuses year 0000, which timestamptz has no value for (it was a 500 inside the query)', () => {
        expect(parseDbKeysetCursor(encodeKeysetCursor({ at: '0000-01-01T00:00:00Z', id }))).toEqual({ kind: 'invalid' })
    })

    it('refuses an id that is not a uuid', () => {
        expect(parseDbKeysetCursor(encodeKeysetCursor({ at: '2026-01-01T00:00:00Z', id: 'not-a-uuid' }))).toEqual({
            kind: 'invalid',
        })
    })
})
