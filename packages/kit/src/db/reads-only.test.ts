import {
    DummyDriver,
    ExpressionWrapper,
    Kysely,
    ParensNode,
    PostgresAdapter,
    PostgresIntrospector,
    PostgresQueryCompiler,
    sql,
    type RawBuilder,
    type Transaction,
} from 'kysely'
import { describe, expect, it } from 'vitest'
import { NotAReadError, readsOnly } from './reads-only'
import type { DB } from './schema'

/**
 * What read-only tenant work may send, judged before it is sent (./reads-only.ts). What the database refuses after that, on
 * every engine, is ../adapters/real/tenant-read.contract.test.ts.
 */
const db = new Kysely<DB>({
    dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => new DummyDriver(),
        createIntrospector: (kysely) => new PostgresIntrospector(kysely),
        createQueryCompiler: () => new PostgresQueryCompiler(),
    },
})

const inReadOnlyWork = <T>(work: (trx: Transaction<DB>) => Promise<T>) =>
    db.transaction().execute((trx) => work(readsOnly(trx)))
const sent = (statement: RawBuilder<unknown>) => inReadOnlyWork((trx) => statement.execute(trx))

describe('read-only tenant work', () => {
    it.each([
        ['a query', (trx: Transaction<DB>) => trx.selectFrom('jobs').select('id').execute()],
        [
            'a query over another',
            (trx: Transaction<DB>) =>
                trx
                    .with('mine', (on) => on.selectFrom('jobs').select('id'))
                    .selectFrom('mine')
                    .selectAll()
                    .union(trx.selectFrom('jobs').select('id'))
                    .execute(),
        ],
    ])('sends %s', async (_, work) => {
        await expect(inReadOnlyWork(work)).resolves.toEqual([])
    })

    it.each([
        sql`select 1`,
        sql`  (SELECT 1) union (select 2)`,
        sql`with x as (select 1) select * from x`,
        sql`values (1)`,
        sql`table jobs`,
        sql`explain analyze select 1`,
        sql`show timezone`,
        sql`select current_setting('app.mark', true)`,
        sql`${sql.raw('select')} 1`,
        // Not told apart here, and left to the database.
        sql`${db
            .selectFrom('jobs')
            .select('id')
            .$call(
                (query) => new ExpressionWrapper(ParensNode.create(query.toOperationNode())),
            )} union all select id from jobs`,
        sql`/* a note */ select 1`,
        sql`${sql.ref('jobs')}`,
    ])('sends a raw read (%#)', async (statement) => {
        await expect(sent(statement)).resolves.toMatchObject({ rows: [] })
    })

    it.each([
        ['INSERT', sql`insert into jobs default values`],
        ['UPDATE', sql`  update jobs set kind = 'x'`],
        ['DELETE', sql`Delete from jobs`],
        ['SET', sql`set local role none`],
        ['SAVEPOINT', sql`savepoint here`],
        ['LOCK', sql`lock table jobs`],
        ['CALL', sql`call something()`],
        ['set_config', sql`select set_config('app.mark', ${'x'}, true)`],
        ['set_config', sql`  SELECT pg_catalog.set_config ('app.mark', 'x', true) as s`],
        ['set_config', sql`${sql.raw("select set_config('app.mark', 'x', true)")}`],
        ['set_config', sql`(select all set_config('app.mark', 'x', true))`],
        ['DELETE', sql`${sql.raw('delete from jobs')} where ${sql.ref('id')} = 'x'`],
    ])('refuses a raw %s, by name and with the code Postgres gives one', async (keyword, statement) => {
        const refusal = await sent(statement).catch((error: unknown) => error)
        expect(refusal).toBeInstanceOf(NotAReadError)
        expect(refusal).toMatchObject({ code: '25006', message: expect.stringContaining(`\`${keyword}\``) as string })
    })

    it.each([
        ['Insert', (trx: Transaction<DB>) => trx.insertInto('jobs').defaultValues().execute()],
        ['Update', (trx: Transaction<DB>) => trx.updateTable('jobs').set({ kind: 'x' }).execute()],
        ['Delete', (trx: Transaction<DB>) => trx.deleteFrom('jobs').execute()],
        ['DropTable', (trx: Transaction<DB>) => trx.schema.dropTable('jobs').execute()],
    ])('refuses a built %s', async (what, work) => {
        await expect(inReadOnlyWork<unknown>(work)).rejects.toThrow(`ran a ${what}:`)
    })

    it('leaves the transaction it was given as it was', async () => {
        await db.transaction().execute(async (trx) => {
            readsOnly(trx)
            await expect(trx.deleteFrom('jobs').execute()).resolves.toHaveLength(1)
        })
    })
})
