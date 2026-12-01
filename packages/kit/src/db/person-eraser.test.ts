import { Kysely, sql, type Transaction } from 'kysely'
import { describe, expect, it } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { family } from './family'
import { migrateRegistryToLatest } from './migrate'
import { frameworkMigrations } from './migrations'
import {
    createPersonEraser,
    dropPersonEraser,
    FRAMEWORK_PERSON_TABLES,
    type PersonEraserSpec,
    personEraserName,
    personEraserSpecProblems,
    personEraserSql,
} from './person-eraser'
import { newErasureToken } from './personal-data'
import type { DB } from './schema'
import { runWithTenant } from './with-tenant'

const keep = {
    table: 'depot_logs',
    match: { logged_by: 'id', logger_email: 'email' },
    erase: { logged_by: 'pseudonym', logger_email: 'unlinked', note: 'blank', note_html: 'null' },
    rows: 'keep',
} as const satisfies PersonEraserSpec

describe('personEraserSpecProblems', () => {
    it('accepts a keep spec and a delete spec', () => {
        expect(personEraserSpecProblems(keep)).toEqual([])
        expect(personEraserSpecProblems({ table: 'depot_marks', match: { marker: 'id' }, rows: 'delete' })).toEqual([])
    })

    it.each([
        ['a table that is not a plain identifier', { ...keep, table: 'Depot Logs' }, /lower-case letters/],
        ['a table name too long to name its eraser', { ...keep, table: 'x'.repeat(48) }, /longer than 47/],
        ['a framework table, which sssb_erase_person covers', { ...keep, table: 'audit_events' }, /framework's/],
        ['no match column', { ...keep, match: {}, erase: { note: 'blank' } }, /names no column/],
        ['tenant_id as a match column', { ...keep, match: { ...keep.match, tenant_id: 'id' } }, /cannot name a person/],
        ['a match kind that is not id or email', { ...keep, match: { logged_by: 'name' } }, /'id' or 'email'/],
        [
            'a match column left out of erase',
            { ...keep, erase: { logged_by: 'pseudonym' } },
            /logger_email.*not in `erase`/,
        ],
        ['an unknown action', { ...keep, erase: { ...keep.erase, note: 'scramble' } }, /'pseudonym', 'unlinked'/],
        ['erasing the row id', { ...keep, erase: { ...keep.erase, id: 'null' } }, /`id` cannot be erased/],
        [
            'keep with no erase',
            { table: 'depot_logs', match: { logged_by: 'id' }, erase: {}, rows: 'keep' },
            /needs `erase`/,
        ],
        [
            'delete with an erase',
            { table: 'depot_marks', match: { m: 'id' }, erase: { m: 'null' }, rows: 'delete' },
            /leave it out/,
        ],
        ['rows that is neither', { ...keep, rows: 'archive' }, /'keep' or 'delete'/],
    ])('refuses %s', (_label, spec, reason) => {
        expect(personEraserSpecProblems(spec as unknown as PersonEraserSpec).join('; ')).toMatch(reason)
    })

    it('names the eraser after the table, and writes no function for a spec with problems', () => {
        expect(personEraserName('depot_logs')).toBe('sssb_erase_from_depot_logs')
        expect(() => personEraserSql({ ...keep, table: 'audit_events' })).toThrow(/framework's/)
    })

    it('writes equality matches only, a match column replaced only where it named the person, and the tenant filter', () => {
        const body = personEraserSql(keep)
        expect(body).toContain('SECURITY DEFINER')
        expect(body).toContain('SET search_path = pg_catalog, pg_temp')
        expect(body).toContain('#variable_conflict use_variable')
        expect(body).toContain('UPDATE public."depot_logs" SET')
        expect(body).toContain(
            `"logged_by" = CASE WHEN "depot_logs"."logged_by" = p_user_id THEN p_pseudonym ELSE "depot_logs"."logged_by" END`,
        )
        expect(body).toContain(
            `"logger_email" = CASE WHEN pg_catalog.lower("depot_logs"."logger_email") = ANY (v_emails) THEN p_unlinked ELSE "depot_logs"."logger_email" END`,
        )
        expect(body).toContain(`"note" = ''`)
        expect(body).toContain(`"note_html" = NULL`)
        expect(body).toContain(
            'WHERE "depot_logs"."tenant_id" = v_tenant AND ("depot_logs"."logged_by" = p_user_id OR pg_catalog.lower("depot_logs"."logger_email") = ANY (v_emails))',
        )
        expect(body).toContain("r.kind = 'erase' AND r.state IN ('running', 'settling')")
        expect(body).not.toMatch(/\b(I?LIKE|SIMILAR TO)\b|~~/)
        const deleting = personEraserSql({ table: 'depot_marks', match: { marker: 'id' }, rows: 'delete' })
        expect(deleting).toContain(
            'DELETE FROM public."depot_marks" WHERE "depot_marks"."tenant_id" = v_tenant AND ("depot_marks"."marker" = p_user_id)',
        )
    })
})

describe('createPersonEraser on pglite', () => {
    const open = async () => {
        const db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
        await migrateRegistryToLatest(db, frameworkMigrations)
        return db
    }

    it('FRAMEWORK_PERSON_TABLES is exactly the tables the framework migrations create', async () => {
        const db = await open()
        try {
            const { rows } = await sql<{ relname: string }>`
                SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname NOT LIKE 'kysely_%' ORDER BY 1`.execute(db)
            expect(rows.map((row) => row.relname)).toEqual([...FRAMEWORK_PERSON_TABLES].sort())
        } finally {
            await db.destroy()
        }
    })

    it('refuses a table that is missing, has no tenant_id, or whose columns do not fit the actions', async () => {
        const db = await open()
        try {
            await expect(createPersonEraser(db, keep)).rejects.toThrow(/no table `public.depot_logs`/)
            await sql`CREATE TABLE depot_logs (id uuid PRIMARY KEY, logged_by text NOT NULL, logger_email integer, note text NOT NULL, note_html text NOT NULL)`.execute(
                db,
            )
            const thrown = await createPersonEraser(db, keep).catch((error: Error) => error.message)
            expect(thrown).toMatch(/no `tenant_id uuid` column/)
            expect(thrown).toMatch(/`logger_email` is `integer`/)
            expect(thrown).toMatch(/`note_html` is NOT NULL/)
            // A replacement that does not fit, and a table whose policies do not cover the eraser's write.
            await sql`DROP TABLE depot_logs`.execute(db)
            await sql`CREATE TABLE depot_logs (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, logged_by varchar(20) NOT NULL,
                logger_email text NOT NULL, note text NOT NULL, note_html text)`.execute(db)
            await sql`ALTER TABLE depot_logs ENABLE ROW LEVEL SECURITY`.execute(db)
            await sql`ALTER TABLE depot_logs FORCE ROW LEVEL SECURITY`.execute(db)
            await sql`CREATE POLICY reads ON depot_logs FOR SELECT TO app_user USING (true)`.execute(db)
            await sql`CREATE POLICY writes ON depot_logs FOR UPDATE USING (true)`.execute(db)
            // A non-superuser owner, as Aurora's master user is: the policies bind it.
            await sql`CREATE ROLE depot_owner NOLOGIN`.execute(db)
            await sql`GRANT ALL ON depot_logs, personal_data_requests TO depot_owner`.execute(db)
            const asOwner = (work: (trx: Transaction<DB>) => Promise<string>) =>
                db.transaction().execute(async (trx) => {
                    await sql`SET LOCAL ROLE depot_owner`.execute(trx)
                    return work(trx)
                })
            const narrow = await asOwner((trx) =>
                createPersonEraser(trx, keep).then(
                    () => '',
                    (error: Error) => error.message,
                ),
            )
            expect(narrow).toMatch(/`logged_by` holds at most 20 characters; a replacement is 43/)
            // UPDATE is covered for every role, SELECT only for app_user: the owner's UPDATE would match nothing.
            expect(narrow).toMatch(/covering SELECT and UPDATE/)
            // A superuser is bound by no policy, so the same table passes that check for it.
            const asSuperuser = await createPersonEraser(db, keep).catch((error: Error) => error.message)
            expect(asSuperuser).not.toMatch(/covering SELECT/)
            // Nor can a role that cannot read the requests write an eraser that reads them.
            await sql`REVOKE ALL ON personal_data_requests FROM depot_owner`.execute(db)
            const blind = await asOwner((trx) =>
                createPersonEraser(trx, keep).then(
                    () => '',
                    (error: Error) => error.message,
                ),
            )
            expect(blind).toMatch(/cannot read `public.personal_data_requests`/)
            const functions = await sql`SELECT 1 FROM pg_proc WHERE proname = 'sssb_erase_from_depot_logs'`.execute(db)
            expect(functions.rows).toHaveLength(0)
        } finally {
            await db.destroy()
        }
    })

    it('writes a function app_user may run and PUBLIC may not, which keeps to the tenant set, and drops it again', async () => {
        const db = await open()
        try {
            const [harbor] = await db
                .insertInto('tenants')
                .values({ slug: 'harbor', name: 'Harbor' })
                .returning('id')
                .execute()
            const [lakeside] = await db
                .insertInto('tenants')
                .values({ slug: 'lakeside', name: 'Lakeside' })
                .returning('id')
                .execute()
            // Columns named as the function's own variables, and as PL/pgSQL's FOUND: every column it reads is
            // qualified, so none of them is ambiguous.
            await sql`CREATE TABLE depot_logs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
                logged_by text NOT NULL, logger_email text NOT NULL, note text NOT NULL, note_html text,
                v_tenant text, v_emails text, p_user_id text, found text)`.execute(db)
            await sql`GRANT SELECT, INSERT ON depot_logs TO app_user`.execute(db)
            await createPersonEraser(db, keep)
            for (const tenant of [harbor!.id, lakeside!.id]) {
                await sql`INSERT INTO depot_logs (tenant_id, logged_by, logger_email, note, note_html)
                    VALUES (${tenant}, 'fixture-steward', 'Steward@Depot.Test', 'checked', '<b>checked</b>')`.execute(
                    db,
                )
            }
            const privileges = await sql<{ app_user: boolean; public: boolean }>`
                SELECT has_function_privilege('app_user', 'sssb_erase_from_depot_logs(text, text[], text, text)', 'EXECUTE') AS app_user,
                       has_function_privilege('public', 'sssb_erase_from_depot_logs(text, text[], text, text)', 'EXECUTE') AS public`.execute(
                db,
            )
            expect(privileges.rows[0]).toEqual({ app_user: true, public: false })

            const input = {
                userId: 'fixture-steward',
                emails: ['steward@depot.test'],
                pseudonym: newErasureToken(),
                unlinked: newErasureToken(),
            }
            const erase = () =>
                runWithTenant(db, harbor!.id, (trx) =>
                    family.callPersonEraser(trx, personEraserName('depot_logs'), input),
                )
            // No erase request names them yet: refused.
            await expect(erase()).rejects.toThrow(/no running erase request/)
            await db
                .insertInto('personal_data_requests')
                .values({
                    tenant_id: harbor!.id,
                    kind: 'erase',
                    state: 'running',
                    subject_user_id: input.userId,
                    subject_emails: input.emails,
                    pseudonym: input.pseudonym,
                    unlinked: input.unlinked,
                    requested_by: 'fixture-steward',
                })
                .execute()
            expect(await erase()).toBe(1)
            const { rows } = await sql<{
                tenant_id: string
                logged_by: string
                logger_email: string
                note: string
                note_html: string | null
            }>`
                SELECT tenant_id, logged_by, logger_email, note, note_html FROM depot_logs`.execute(db)
            expect(rows.find((row) => row.tenant_id === harbor!.id)).toEqual({
                tenant_id: harbor!.id,
                logged_by: input.pseudonym,
                logger_email: input.unlinked,
                note: '',
                note_html: null,
            })
            expect(rows.find((row) => row.tenant_id === lakeside!.id)?.logged_by).toBe('fixture-steward')

            await dropPersonEraser(db, 'depot_logs')
            const functions = await sql`SELECT 1 FROM pg_proc WHERE proname = 'sssb_erase_from_depot_logs'`.execute(db)
            expect(functions.rows).toHaveLength(0)
        } finally {
            await db.destroy()
        }
    })

    it('calls only a person eraser by name', async () => {
        const db = await open()
        try {
            const [harbor] = await db
                .insertInto('tenants')
                .values({ slug: 'harbor', name: 'Harbor' })
                .returning('id')
                .execute()
            const input = { userId: 'u', emails: [], pseudonym: newErasureToken(), unlinked: newErasureToken() }
            for (const name of ['pg_sleep', 'sssb_erase_person; DROP TABLE jobs', 'SSSB_ERASE_PERSON', 'sssb_erase_']) {
                await expect(
                    runWithTenant(db, harbor!.id, (trx) => family.callPersonEraser(trx, name, input)),
                ).rejects.toThrow(/not a person eraser's name/)
            }
        } finally {
            await db.destroy()
        }
    })
})
