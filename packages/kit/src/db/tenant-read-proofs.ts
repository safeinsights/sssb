import { type Kysely, sql } from 'kysely'
import { TENANT_READ_BODY } from './migrations/0048_tenant_read'
import { NotAReadError } from './reads-only'
import type { RlsProofSuite } from './rls-proofs'
import type { DB } from './schema'
import { runWithTenant } from './with-tenant'

/**
 * Read-only tenant work, and the function behind it on the RDS Data API (migration 0048, safeinsights/sssb#1233), on every
 * engine and pass the proof suite runs on: pglite, `pg` and the Data API, as a superuser and as a non-superuser owner.
 *
 * - `public.sssb_tenant_read` does what SSSB shipped, and nothing that runs as `app_user` may call it. It switches role, and
 *   it takes the tenant as an argument, so an app's migration that granted it to `app_user` would let a request's statement
 *   read whatever tenant an argument names, past the scope `withTenant` set; here that fails in the app's own run.
 * - Called by the login, it reads the tenant it is given and no other, and leaves the caller's role and tenant as they were.
 * - `withTenant`'s `{ readOnly: true }`, through the port under proof, reads the same and writes nothing.
 *
 * What it does with every kind of statement, value and failure is the kit's own contract test,
 * ../adapters/real/tenant-read.contract.test.ts.
 */
export const tenantReadProofs: RlsProofSuite = async (context) => {
    const { db, appDb, dbPort, expect, alphaTenantId, demoTenantId, alphaOrgId, demoOrgId } = context

    expect((await tenantReadProblems(db)).join('\n')).toBe('')

    const marker = `tenant-read-${Date.now()}`
    await db
        .insertInto('jobs')
        .values(
            [
                { tenant_id: alphaTenantId, org_id: alphaOrgId },
                { tenant_id: demoTenantId, org_id: demoOrgId },
            ].map((owner) => ({ ...owner, kind: 'digest-email', payload: {}, requested_by: marker })),
        )
        .execute()

    // ---- the function, called as the login that serves requests ----
    const call = async (tenantId: string): Promise<string> => {
        const text = 'select tenant_id from public.jobs where requested_by = $1'
        const { rows } = await sql<{ cells: (string | null)[] | null }>`
            SELECT cells FROM public.sssb_tenant_read(${tenantId}::text, ${text}::text, ${JSON.stringify([marker])}::jsonb)
        `.execute(appDb)
        return rows.flatMap((row) => row.cells ?? []).join()
    }
    expect(await call(alphaTenantId)).toBe(alphaTenantId)
    expect(await call(demoTenantId)).toBe(demoTenantId)
    expect(await call('')).toBe('')

    // Inside one transaction, where nothing but the function itself can have put them back.
    const around = await appDb.transaction().execute(async (trx) => {
        const now = async () => {
            const { rows } = await sql<{ now: string }>`
                SELECT current_user::text || ' in ' || COALESCE(current_setting('app.current_tenant', true), '') AS now
            `.execute(trx)
            return rows[0]!.now
        }
        await sql`SELECT set_config('app.current_tenant', ${demoTenantId}::text, true)`.execute(trx)
        const before = await now()
        await sql`SELECT cells FROM public.sssb_tenant_read(${alphaTenantId}::text, 'select 1 as one', '[]'::jsonb)`.execute(
            trx,
        )
        return { before, after: await now() }
    })
    expect(around.after).toBe(around.before)

    // ---- a request transaction cannot call it, for any tenant ----
    const refusal = (work: Promise<unknown>) =>
        work.then(
            () => 'ran',
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
        )
    const inside = await refusal(
        runWithTenant(appDb, alphaTenantId, (trx) =>
            sql`SELECT cells FROM public.sssb_tenant_read(${demoTenantId}::text, 'select 1 as one', '[]'::jsonb)`.execute(
                trx,
            ),
        ),
    )
    expect(/permission denied for function sssb_tenant_read/.test(inside)).toBe(true)

    // ---- read-only work, through the port ----
    const read = (tenantId: string) =>
        dbPort.withTenant(
            tenantId,
            (trx) => trx.selectFrom('jobs').select('tenant_id').where('requested_by', '=', marker).execute(),
            { readOnly: true },
        )
    expect((await read(alphaTenantId)).map((row) => row.tenant_id).join()).toBe(alphaTenantId)
    expect((await read(demoTenantId)).map((row) => row.tenant_id).join()).toBe(demoTenantId)
    expect((await read('')).length).toBe(0)

    const row = { tenant_id: alphaTenantId, org_id: alphaOrgId, kind: 'digest-email', payload: {} }
    const inserting = await dbPort
        .withTenant(alphaTenantId, (trx) => trx.insertInto('jobs').values(row).execute(), { readOnly: true })
        .catch((error: unknown) => error)
    expect(inserting instanceof NotAReadError).toBe(true)
    // The database's own refusal, for what no look at a statement's first word can tell.
    const locking = await refusal(
        dbPort.withTenant(alphaTenantId, (trx) => trx.selectFrom('jobs').select('id').forUpdate().execute(), {
            readOnly: true,
        }),
    )
    expect(/in a read-only transaction/.test(locking)).toBe(true)
    // The control: the same insert in ordinary work.
    const inserted = await dbPort.withTenant(alphaTenantId, (trx) =>
        trx.insertInto('jobs').values(row).returning('tenant_id').execute(),
    )
    expect(inserted.length).toBe(1)
}

/** What `db`'s `public.sssb_tenant_read` is that SSSB did not ship, a line each: none, on a database SSSB migrated. */
export async function tenantReadProblems(db: Kysely<DB>): Promise<string[]> {
    const { rows } = await sql<{
        signature: string
        result: string
        language: string
        kind: string
        volatility: string
        strict: boolean
        definer: boolean
        leakproof: boolean
        config: string[] | null
        body: string
        owned_by_app: boolean
        app_may_call: boolean
        reaches_app: string | null
    }>`
        SELECT pg_catalog.quote_ident(n.nspname) || '.' || p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')'
                                                                    AS signature,
               pg_catalog.pg_get_function_result(p.oid)             AS result,
               l.lanname::text                                      AS language,
               p.prokind::text                                      AS kind,
               p.provolatile::text                                  AS volatility,
               p.proisstrict                                        AS strict,
               p.prosecdef                                          AS definer,
               p.proleakproof                                       AS leakproof,
               p.proconfig                                          AS config,
               p.prosrc                                             AS body,
               pg_catalog.pg_has_role('app_user', p.proowner, 'MEMBER')                 AS owned_by_app,
               pg_catalog.has_function_privilege('app_user', p.oid, 'EXECUTE')          AS app_may_call,
               (SELECT string_agg(CASE WHEN e.grantee = 0 THEN 'PUBLIC' ELSE e.grantee::regrole::text END, ', ')
                FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) e
                WHERE e.privilege_type = 'EXECUTE'
                  AND (e.grantee = 0 OR pg_catalog.pg_has_role('app_user', e.grantee, 'MEMBER')))        AS reaches_app
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        JOIN pg_catalog.pg_language l ON l.oid = p.prolang
        WHERE p.proname = 'sssb_tenant_read'
        ORDER BY 1
    `.execute(db)
    const problems: string[] = []
    const SIGNATURE = 'public.sssb_tenant_read(text, text, jsonb)'
    const shipped = rows.find((row) => row.signature === SIGNATURE)
    for (const row of rows) {
        // Another of the name, in any schema, could be the one a call means.
        if (row !== shipped) problems.push(`${row.signature}: SSSB ships only ${SIGNATURE}`)
    }
    if (!shipped) return [...problems, `${SIGNATURE}: not there`]
    const held: readonly [string, unknown, unknown][] = [
        ['returns', shipped.result, 'TABLE(head jsonb, cells jsonb)'],
        ['language', shipped.language, 'plpgsql'],
        ['kind', shipped.kind, 'f'],
        ['volatility', shipped.volatility, 'v'],
        // With it a NULL text or NULL parameters would answer no rows, where the body refuses them.
        ['strict', shipped.strict, false],
        ['security definer', shipped.definer, false],
        ['leakproof', shipped.leakproof, false],
        ['settings', JSON.stringify(shipped.config), JSON.stringify(['role=app_user'])],
        ['body', shipped.body === TENANT_READ_BODY ? 'as shipped' : 'changed', 'as shipped'],
        ['owned by a role of app_user', shipped.owned_by_app, false],
        ['app_user may call it', shipped.app_may_call, false],
        ['granted to', shipped.reaches_app ?? 'nobody app_user is', 'nobody app_user is'],
    ]
    for (const [what, is, ships] of held) {
        if (is !== ships) problems.push(`${SIGNATURE}: ${what}: ${String(is)}, where SSSB ships ${String(ships)}`)
    }
    return problems
}
