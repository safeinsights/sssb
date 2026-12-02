import { AssertionError } from 'node:assert'
import { Kysely, sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { type ErasedAccount, expectPersonErased } from './index'

// The scan on a bare pglite with tables of its own: what it reads (text-like columns of every schema, arrays and json
// included), what it skips (another tenant's rows, other types), and when a value holds a person.
let db: Kysely<unknown>
const HARBOR = '00000000-0000-4000-8000-000000000001'
const LAKESIDE = '00000000-0000-4000-8000-000000000002'
const person: ErasedAccount = { id: 'fixture-lead', emails: ['Ada.Keeper@example.test'] }

beforeAll(async () => {
    db = new Kysely<unknown>({ dialect: new PGliteDialect(openPglite()) })
    for (const statement of [
        sql`CREATE TABLE notes (tenant_id uuid NOT NULL, author text, body varchar(200), tags text[], detail jsonb, n int)`,
        sql`CREATE SCHEMA ledger`,
        sql`CREATE TABLE ledger.lines (tenant_id uuid NOT NULL, memo char(40))`,
        sql`CREATE TABLE settings (owner text)`,
    ]) {
        await statement.execute(db)
    }
})

afterAll(async () => {
    await db.destroy()
})

const clear = () => sql`TRUNCATE notes, ledger.lines, settings`.execute(db)

describe('expectPersonErased', () => {
    it('passes when nothing in the tenant holds the person, whatever another tenant holds', async () => {
        await clear()
        await sql`INSERT INTO notes (tenant_id, author, body) VALUES
            (${HARBOR}::uuid, 'erased:x', 'nothing here'),
            (${LAKESIDE}::uuid, 'fixture-lead', 'ada.keeper@example.test')`.execute(db)
        await expect(expectPersonErased(db, HARBOR, person)).resolves.toBeUndefined()
    })

    it('names each column that still holds the id or an address, in any schema, arrays and json included', async () => {
        await clear()
        await sql`INSERT INTO notes (tenant_id, author, body, tags, detail) VALUES
            (${HARBOR}::uuid, 'fixture-lead', 'mail ADA.KEEPER@EXAMPLE.TEST.', ARRAY['x', 'fixture-lead'],
             ${JSON.stringify({ deep: [{ by: 'ada.keeper@example.test' }] })}::jsonb)`.execute(db)
        await sql`INSERT INTO ledger.lines VALUES (${HARBOR}::uuid, 'fixture-lead')`.execute(db)
        // No tenant_id: read whole.
        await sql`INSERT INTO settings VALUES ('fixture-lead')`.execute(db)
        const failure = await expectPersonErased(db, HARBOR, person).then(
            () => null,
            (error: unknown) => error,
        )
        expect(failure).toBeInstanceOf(AssertionError)
        const message = (failure as AssertionError).message
        for (const line of [
            'public.notes.author holds their id (1 row)',
            'public.notes.body holds Ada.Keeper@example.test (1 row)',
            'public.notes.tags holds their id (1 row)',
            'public.notes.detail holds Ada.Keeper@example.test (1 row)',
            'ledger.lines.memo holds their id (1 row)',
            'public.settings.owner holds their id (1 row)',
        ]) {
            expect(message).toContain(line)
        }
    })

    it('does not read an id or an address run on into a longer one as the person', async () => {
        await clear()
        await sql`INSERT INTO notes (tenant_id, author, body, tags) VALUES
            (${HARBOR}::uuid, 'fixture-leader', 'xada.keeper@example.test', ARRAY['fixture-lead_2']),
            (${HARBOR}::uuid, 'my-fixture-lead', 'ada.keeper@example.testing', NULL)`.execute(db)
        await expect(expectPersonErased(db, HARBOR, person)).resolves.toBeUndefined()
    })
})
