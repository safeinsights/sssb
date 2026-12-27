import { type Kysely, sql } from 'kysely'

/**
 * `public.sssb_describe(p_sql text) RETURNS text[]` (safeinsights/sssb#1230): the types Postgres infers for the
 * placeholders of `p_sql`, in order, as an explicit cast names them. The RDS Data API driver asks for them before it
 * sends a statement whose types it does not know (../../adapters/real/rds-data-dialect.ts), and every call to the Data API is
 * an HTTPS request: PREPARE, the read of `pg_prepared_statements` and DEALLOCATE were three, five outside a
 * transaction. This does the three in one statement. The `pg` transport and the simulated database never call it.
 *
 * - It REFUSES any text holding a semicolon, in a literal or a comment too. PL/pgSQL's `EXECUTE` runs every statement
 *   in its string, so a second statement after a `;` would run here, where the Data API and node-postgres refuse several
 *   statements in one call. With no semicolon the string is one PREPARE, which parses `p_sql` and runs none of it.
 *   The driver never sends it such a text: it asks about one in the three calls.
 * - It is an INVOKER function with no settings of its own, and it switches no role: `p_sql` is read as the caller would
 *   have it read, under the caller's role, privileges and `search_path`. It gives a caller nothing it could not do with
 *   PREPARE itself, so everyone may execute it: `withTenant`'s statements are described as `app_user`, and an app's
 *   own role's (`appRoles`) as that role. The grant is written out, since a deployment may have revoked the default.
 * - A type is named without its length, and a domain by the type under it: the dialect says why (its `inferredTypes`).
 * - A text Postgres cannot prepare raises what the statement itself would, and aborts the transaction as it would.
 *
 * A server on a database without this function (one deployed before its migration ran) asks in the three calls.
 *
 * It names the object it creates (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
    await sql`
        CREATE FUNCTION public.sssb_describe(p_sql text)
        RETURNS text[]
        LANGUAGE plpgsql
        VOLATILE
        AS $fn$
        DECLARE
            v_name text := 'sssb_describe_' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '');
            v_types text[];
        BEGIN
            IF p_sql IS NULL OR pg_catalog.strpos(p_sql, ';') > 0 THEN
                RAISE EXCEPTION 'sssb_describe: takes one statement with no semicolon in it'
                    USING ERRCODE = 'feature_not_supported';
            END IF;
            EXECUTE pg_catalog.format('PREPARE %I AS %s', v_name, p_sql);
            WITH RECURSIVE params AS (
                SELECT u.i, u.t::oid AS oid
                FROM pg_catalog.pg_prepared_statements p,
                    pg_catalog.unnest(p.parameter_types) WITH ORDINALITY AS u(t, i)
                WHERE p.name = v_name
            ), walk AS (
                SELECT i, oid FROM params
                UNION ALL
                SELECT w.i, ty.typbasetype
                FROM walk w JOIN pg_catalog.pg_type ty ON ty.oid = w.oid
                WHERE ty.typtype = 'd'
            )
            SELECT ARRAY(
                SELECT pg_catalog.format_type(w.oid, -1)
                FROM walk w JOIN pg_catalog.pg_type ty ON ty.oid = w.oid
                WHERE ty.typtype <> 'd'
                ORDER BY w.i
            ) INTO v_types;
            EXECUTE pg_catalog.format('DEALLOCATE %I', v_name);
            RETURN v_types;
        END
        $fn$
    `.execute(db)
    await sql`GRANT EXECUTE ON FUNCTION public.sssb_describe(text) TO PUBLIC`.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
    await sql`DROP FUNCTION public.sssb_describe(text)`.execute(db)
}
