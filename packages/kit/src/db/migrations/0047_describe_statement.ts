import { type Kysely, sql } from 'kysely'
import { baseTypeNames } from '../describe-sql'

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
 *   own role's (`appRoles`) as that role. The grant is written out, and `app_user` named in it, since
 *   a deployment may revoke PUBLIC's. A role that may not call it is asked about in the three calls.
 * - A type is named without its length, and a domain by the type under it: `../describe-sql.ts` says why.
 * - A text Postgres cannot prepare raises what the statement itself would, and aborts the transaction as it would.
 *
 * A server on a database without this function (one deployed before its migration ran) asks in the three calls.
 *
 * It names the object it creates (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
    await sql`
        CREATE FUNCTION public.sssb_describe(p_sql pg_catalog.text)
        RETURNS pg_catalog.text[]
        LANGUAGE plpgsql
        VOLATILE
        AS $fn$
        DECLARE
            v_name pg_catalog.text := pg_catalog.concat(
                'sssb_describe_', pg_catalog.replace(pg_catalog.gen_random_uuid()::pg_catalog.text, '-', ''));
            v_types pg_catalog.text[];
        BEGIN
            IF p_sql IS NULL OR pg_catalog.strpos(p_sql, ';') OPERATOR(pg_catalog.>) 0 THEN
                RAISE EXCEPTION 'sssb_describe: takes one statement with no semicolon in it'
                    USING ERRCODE = 'feature_not_supported';
            END IF;
            EXECUTE pg_catalog.format('PREPARE %I AS %s', v_name, p_sql);
            SELECT ${sql.raw(baseTypeNames('p.parameter_types'))} INTO v_types
            FROM pg_catalog.pg_prepared_statements p
            WHERE p.name OPERATOR(pg_catalog.=) v_name;
            EXECUTE pg_catalog.format('DEALLOCATE %I', v_name);
            RETURN v_types;
        END
        $fn$
    `.execute(db)
    await sql`GRANT EXECUTE ON FUNCTION public.sssb_describe(text) TO PUBLIC, app_user`.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
    await sql`DROP FUNCTION public.sssb_describe(text)`.execute(db)
}
