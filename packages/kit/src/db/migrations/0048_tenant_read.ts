import { type Kysely, sql } from 'kysely'
import { baseTypeNames } from '../describe-sql'

/**
 * The body of `public.sssb_tenant_read`, exactly as Postgres keeps it (`pg_proc.prosrc`): ../tenant-read-proofs.ts holds
 * every app's database to it. FROZEN once released, as an applied migration is: a change is a new migration with a body
 * of its own, which the proof then reads.
 */
export const TENANT_READ_BODY = `
DECLARE
    v_id pg_catalog.text := pg_catalog.replace(pg_catalog.gen_random_uuid()::pg_catalog.text, '-', '');
    v_read pg_catalog.text := pg_catalog.concat('sssb_read_', v_id);
    v_rows pg_catalog.text := pg_catalog.concat('sssb_rows_', v_id);
    v_o pg_catalog.text := pg_catalog.concat('sssb_o_', v_id);
    v_q pg_catalog.text := pg_catalog.concat('sssb_q_', v_id);
    v_tenant_before pg_catalog.text := pg_catalog.current_setting('app.current_tenant', true);
    v_params_before pg_catalog.text := pg_catalog.current_setting('sssb.read_params', true);
    v_params pg_catalog.text[];
    v_types pg_catalog.text[];
    v_cells pg_catalog.text;
    v_names pg_catalog.text;
    v_args pg_catalog.text;
BEGIN
    PERFORM pg_catalog.set_config('transaction_read_only', 'on', true);
    IF p_sql IS NULL OR pg_catalog.strpos(p_sql, ';') OPERATOR(pg_catalog.>) 0 THEN
        RAISE EXCEPTION 'sssb_tenant_read: takes one statement with no semicolon in it'
            USING ERRCODE = 'feature_not_supported';
    END IF;
    IF p_params IS NULL OR pg_catalog.jsonb_typeof(p_params) OPERATOR(pg_catalog.<>) 'array' THEN
        RAISE EXCEPTION 'sssb_tenant_read: takes its parameters as a JSON array'
            USING ERRCODE = 'invalid_parameter_value';
    END IF;
    PERFORM pg_catalog.set_config('app.current_tenant', COALESCE(p_tenant, ''), true);
    PERFORM pg_catalog.set_config('sssb.read_params', p_params::pg_catalog.text, true);
    BEGIN
        EXECUTE pg_catalog.format('PREPARE %I AS %s', v_read, p_sql);
        SELECT ${baseTypeNames('p.parameter_types')}, ${baseTypeNames('p.result_types')} INTO v_params, v_types
        FROM pg_catalog.pg_prepared_statements p
        WHERE p.name OPERATOR(pg_catalog.=) v_read;
        EXECUTE pg_catalog.format('DEALLOCATE %I', v_read);
        IF pg_catalog.cardinality(v_types) OPERATOR(pg_catalog.=) 0 THEN
            RAISE EXCEPTION 'sssb_tenant_read: takes a statement that returns columns'
                USING ERRCODE = 'feature_not_supported';
        END IF;
        IF pg_catalog.jsonb_array_length(p_params) OPERATOR(pg_catalog.<>) pg_catalog.cardinality(v_params) THEN
            RAISE EXCEPTION 'sssb_tenant_read: the statement takes % parameters, and was sent %',
                pg_catalog.cardinality(v_params), pg_catalog.jsonb_array_length(p_params)
                USING ERRCODE = 'protocol_violation';
        END IF;
        SELECT pg_catalog.string_agg(pg_catalog.format(
                   'CASE WHEN pg_catalog.num_nulls(%1$I.c%2$s) OPERATOR(pg_catalog.=) 0 '
                   'THEN pg_catalog.format(''%%s'', %1$I.c%2$s) END', v_q, i), ', ' ORDER BY i),
               pg_catalog.string_agg(pg_catalog.concat('c', i), ', ' ORDER BY i)
        INTO v_cells, v_names
        FROM pg_catalog.generate_series(1, pg_catalog.cardinality(v_types)) AS i;
        EXECUTE pg_catalog.format(
            'PREPARE %1$I AS SELECT CASE WHEN pg_catalog.row_number() OVER () OPERATOR(pg_catalog.=) 1 THEN '
            '(SELECT pg_catalog.jsonb_agg(k.name ORDER BY k.i) FROM pg_catalog.json_object_keys(pg_catalog.row_to_json(%2$I)) '
            'WITH ORDINALITY AS k(name, i)) END, pg_catalog.to_jsonb(ARRAY[%3$s]::pg_catalog.text[]) '
            'FROM (SELECT * FROM (%4$s
            ) AS %2$I OFFSET 0) AS %2$I CROSS JOIN LATERAL (SELECT %2$I.*) AS %5$I(%6$s)',
            v_rows, v_o, v_cells, p_sql, v_q, v_names);
        SELECT pg_catalog.string_agg(pg_catalog.format(
                   '(pg_catalog.current_setting(''sssb.read_params'')::pg_catalog.jsonb OPERATOR(pg_catalog.->>) %s)::%s',
                   u.i OPERATOR(pg_catalog.-) 1, u.t), ', ' ORDER BY u.i)
        INTO v_args
        FROM pg_catalog.unnest(v_params) WITH ORDINALITY AS u(t, i);
        RETURN QUERY SELECT pg_catalog.to_jsonb(v_types), NULL::pg_catalog.jsonb;
        RETURN QUERY EXECUTE CASE WHEN v_args IS NULL THEN pg_catalog.format('EXECUTE %I', v_rows)
            ELSE pg_catalog.format('EXECUTE %I(%s)', v_rows, v_args) END;
        EXECUTE pg_catalog.format('DEALLOCATE %I', v_rows);
    EXCEPTION WHEN OTHERS OR query_canceled OR assert_failure THEN
        IF EXISTS (SELECT FROM pg_catalog.pg_prepared_statements p WHERE p.name OPERATOR(pg_catalog.=) v_read) THEN
            EXECUTE pg_catalog.format('DEALLOCATE %I', v_read);
        END IF;
        IF EXISTS (SELECT FROM pg_catalog.pg_prepared_statements p WHERE p.name OPERATOR(pg_catalog.=) v_rows) THEN
            EXECUTE pg_catalog.format('DEALLOCATE %I', v_rows);
        END IF;
        RAISE;
    END;
    PERFORM pg_catalog.set_config('app.current_tenant', COALESCE(v_tenant_before, ''), true);
    PERFORM pg_catalog.set_config('sssb.read_params', COALESCE(v_params_before, ''), true);
END
`

/**
 * `public.sssb_tenant_read(p_tenant text, p_sql text, p_params jsonb) RETURNS TABLE(head jsonb, cells jsonb)`
 * (safeinsights/sssb#1233): one read of one tenant, in one autocommitted statement. It is what a read-only `withTenant`
 * sends the RDS Data API (../../adapters/real/rds-data-tenant-read.ts), where begin, scope, describe, read and commit are
 * a call each. The `pg` transport and the simulated database never call it.
 *
 * It answers a row of the result's type names in `head`, then a row for each of the read's: its values as text, by
 * position, in `cells`, and on the first the column names in `head`.
 *
 * **What it promises.** The SQL text is the app's own code, trusted as a `withTenant` callback is; the values arrive only
 * as parameters, and never enter any SQL text. Nothing here withstands a hostile text: inside one statement, a nested query
 * after `set_config('role', 'none', true)` runs as the login, as it does under `withTenant`.
 *
 * - `SET role = app_user` is `withTenant`'s role, for the function's own run: Postgres puts the caller's back. It LOWERS
 *   what the login may do, so row-level security applies. An invoker function, never SECURITY DEFINER.
 * - The body's FIRST statement makes the transaction read-only, which is what refuses a write: a function that writes,
 *   `nextval`, `FOR UPDATE`. (It has to be VOLATILE: PREPARE is refused in a STABLE one, which would not have refused a
 *   function that writes anyway.) Nothing in the call can undo it, so inside a longer transaction it would leave the rest
 *   of it (or of its savepoint) read-only: the driver refuses the call there. A transaction-scoped lock or a `pg_notify` still runs, and the lock is
 *   gone with the statement.
 * - The tenant and the parameters are transaction-local, and put back as they were at the end; an error undoes them. They
 *   are not in the function's `SET` clause, which only a superuser, or a role granted SET on it, may write for a setting Postgres does not
 *   know, and Aurora's owner is neither (`permission denied to set parameter`, found by the owner pass's kind of login).
 * - A text with a semicolon is REFUSED, in a literal or a comment too: PL/pgSQL's `EXECUTE` runs every statement in its
 *   string. The driver never sends it one. A text must also PREPARE by itself, before it is put in anything.
 * - Each value is what its type's output function writes (`format('%s')`), as on the wire. `::text` is not that for a
 *   `bool`, an `inet` or a `char(n)`, and `to_jsonb` of the row would lose a `bigint`'s digits.
 * - `EXECUTE` of a prepared statement takes no `USING`, so each argument reads its value from the setting and casts it, by
 *   the type's name as `../describe-sql.ts` gives it.
 * - A prepared statement outlives a rollback, so every way out removes both, a cancel and a timeout included, which
 *   `OTHERS` alone does not catch. Their names, and the aliases, hold a random id: no column of the text's can be taken
 *   for one, nor one call's statement for another's.
 * - The text ends in a newline inside the wrapper, or its trailing `--` comment would swallow what follows.
 * - `OFFSET 0` keeps Postgres from folding the text into the wrapper, which names each column more than once and would
 *   then work each one out more than once.
 * - Its rows keep the text's order: Postgres neither flattens nor reorders a subquery with an ORDER BY under a projection
 *   and a `row_number()` with no order of its own.
 *
 * **Nothing that runs as `app_user` may call it.** EXECUTE is revoked from everyone but the owner, PUBLIC included, so a
 * statement inside `withTenant` cannot name another tenant through it (one that switches role first can, as it can set the
 * tenant itself), and the RLS coverage check passes it unchanged. A deployment whose app logs in as another role than the
 * migrator grants it to that role; until then the driver reads in a transaction, as it does on a database without the
 * function. It needs Postgres 16 (`result_types`), which `SssbApp` deploys.
 *
 * It names the object it creates (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
    // Postgres checks a new function's body with the function's own settings in force, so as `app_user`, who must then be
    // allowed to execute it. PUBLIC's default would do, and a deployment may have taken that away for every new function.
    // The proof suite runs the body on every engine, which is more than the check does.
    const { rows } = await sql<{ was: string }>`SELECT current_setting('check_function_bodies') AS was`.execute(db)
    await sql`SELECT set_config('check_function_bodies', 'off', true)`.execute(db)
    await sql`
        CREATE FUNCTION public.sssb_tenant_read(
            p_tenant pg_catalog.text, p_sql pg_catalog.text, p_params pg_catalog.jsonb)
        RETURNS TABLE(head pg_catalog.jsonb, cells pg_catalog.jsonb)
        LANGUAGE plpgsql
        VOLATILE
        SET role = app_user
        AS $fn$${sql.raw(TENANT_READ_BODY)}$fn$
    `.execute(db)
    await sql`SELECT set_config('check_function_bodies', ${rows[0]?.was ?? 'on'}::text, true)`.execute(db)
    await sql`REVOKE EXECUTE ON FUNCTION public.sssb_tenant_read(text, text, jsonb) FROM PUBLIC, app_user`.execute(db)
    // And from whoever else a deployment's default privileges gave it to: a role app_user is a member of would do.
    await sql`
        DO $do$
        DECLARE
            v_grantee pg_catalog.text;
        BEGIN
            FOR v_grantee IN
                SELECT pg_catalog.quote_ident(r.rolname)
                FROM pg_catalog.pg_proc p
                CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) e
                JOIN pg_catalog.pg_roles r ON r.oid = e.grantee
                WHERE p.oid = 'public.sssb_tenant_read(text, text, jsonb)'::pg_catalog.regprocedure
                  AND e.grantee <> p.proowner
            LOOP
                EXECUTE 'REVOKE EXECUTE ON FUNCTION public.sssb_tenant_read(text, text, jsonb) FROM ' || v_grantee;
            END LOOP;
        END
        $do$
    `.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
    await sql`DROP FUNCTION public.sssb_tenant_read(text, text, jsonb)`.execute(db)
}
