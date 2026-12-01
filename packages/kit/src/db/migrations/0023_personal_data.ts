import { Kysely, sql } from 'kysely'

/**
 * Personal-data requests and the framework's own erasure (safeinsights/sssb#101; ADR-0004 addendum, 2026-12-01).
 *
 * ── `personal_data_requests` ────────────────────────────────────────────────────────────────────────────────────
 * One row per request to erase a person, or to give them a copy of their data. TENANT-scoped and not org-scoped: a
 * person's login spans every team of the tenant (the `agreements` precedent, 0013). The standard tenant policy, FORCED.
 * `app_user` gets SELECT, INSERT and UPDATE, and no DELETE: a request is the record that an erasure happened.
 *
 * - `kind`: `erase` | `export`; `state`: the request's life (CHECKs below). A request is OPEN until it is `done`,
 *   `cancelled` or `expired`, and the partial unique index makes concurrent requests for one person and kind converge on
 *   the one open row (an INSERT … ON CONFLICT DO NOTHING, then a read).
 * - `subject_user_id` and `subject_emails` name the person, and are NULLED once the request is done: the row must not
 *   keep what the erasure removed. `pseudonym` (the evidence pseudonym, findable again through the replay log) and
 *   `unlinked` (the random token nothing finds again) are what `sssb_erase_person` writes in its place.
 * - `pause_reason` and `last_error` are short codes, never free text (CHECK: at most 64 characters of
 *   `[a-z0-9._-]`), so neither can carry what was erased.
 * - `attempts`, `hold_until`, `next_run_at`: the resume schedule. The due index serves the tick's drain.
 * - `artifact_key`, `expires_at`: an export's archive in storage, and when it goes.
 *
 * ── `sssb_jsonb_replace_strings(doc, exact, folded, replacement)` ─────────────────────────────────────────────────
 * `doc` with every STRING VALUE, at any depth, that equals one of `exact` (as written) or one of `folded` (ignoring
 * case) replaced by `replacement`. Object keys, numbers, booleans and nulls are never touched, and neither is a string
 * that merely contains a target. IMMUTABLE and side-effect free, so it is left executable by PUBLIC (the Postgres
 * default): it reads and writes nothing.
 *
 * ── `sssb_erase_person(p_user_id, p_emails, p_pseudonym, p_unlinked) RETURNS jsonb` ──────────────────────────────
 * Cuts one person out of the framework's tables in the tenant the transaction is scoped to, and returns how many rows
 * each table had changed (plan decision 4, safeinsights/sssb#101). It is `SECURITY DEFINER`, owned by the role that ran
 * this migration, because three of the tables it writes refuse `app_user` an UPDATE or a DELETE on purpose
 * (`audit_events`, `agreement_acceptances`, `notifications`), and that refusal must keep holding for every other path.
 * What bounds it is the ADR-0004 addendum's list, in short:
 *
 * - EXECUTE is revoked from PUBLIC and granted to `app_user` alone;
 * - `search_path` is pinned to `pg_catalog, pg_temp`, and every relation and function it names is schema-qualified;
 * - it RAISES unless `app.current_tenant` is set, and every statement filters `tenant_id` by that setting explicitly as
 *   well as through the policies, because a superuser owner (pglite's, CI's) skips even FORCED row-level security;
 * - both replacements must be `erased:<uuid>` (lower-case) and differ; the id must not be empty or itself a
 *   replacement, so a pseudonym already written can never be swapped for another; every address must look like one
 *   (`x@y`, no spaces), so the walk cannot be aimed at a code in an audit detail;
 * - every comparison is equality, never a pattern: the id exactly, addresses ignoring case;
 * - it is idempotent: what it writes no longer matches, so a second call changes nothing and reports zeros.
 *
 * Per table:
 * - `notifications` to the person, and their `notification_prefs`: deleted (their own rows);
 * - `agreement_acceptances`: kept, `user_id` → the pseudonym (evidence);
 * - `audit_events`: kept; `actor_user_id` and `subject_id` equal to the id (or, for `subject_id`, an address) → the
 *   pseudonym, and any string value in `detail` equal to the id or an address → the pseudonym;
 * - `jobs.requested_by`, `job_schedules.created_by`, `webhook_endpoints.created_by` → the unlinked token (the rows
 *   stay: a job's `retry_of` chain and a schedule's spawns keep pointing at them);
 * - `inbound_emails` from one of their addresses: `from_email` → the unlinked token, `subject` and `body_text` blanked
 *   to `''`, `body_html` NULL;
 * - other people's `notifications`: any string value in `payload` equal to an address or the id → the unlinked token.
 *
 * Left as they are: `job_status_changes` (status codes), `webhook_deliveries` (payloads already sent to their
 * endpoints), and the job rows themselves.
 *
 * Its SQL is written out here, not generated, so the function this migration created on a database stays the function
 * a fresh database gets. A later change is a new migration that replaces it.
 *
 * It names every object it touches (the order-independence rule in ./index.ts): the new table, its index and policy,
 * the two functions, and the eight framework tables the eraser writes, which every database already has by 0023.
 */
export async function up(db: Kysely<any>): Promise<void> {
    await db.schema
        .createTable('personal_data_requests')
        .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
        .addColumn('tenant_id', 'uuid', (col) => col.notNull().references('tenants.id'))
        .addColumn('kind', 'text', (col) => col.notNull())
        .addColumn('state', 'text', (col) => col.notNull().defaultTo('requested'))
        // The person, by the identity provider's id and their addresses; NULLED once the request is done.
        .addColumn('subject_user_id', 'text')
        .addColumn('subject_emails', sql`text[]`)
        // Set on an erase: the findable evidence pseudonym and the unlinked token, each `erased:<uuid>`.
        .addColumn('pseudonym', 'text')
        .addColumn('unlinked', 'text')
        // Who asked: the person themselves, an operator, or a service caller (an actor id, never an address).
        .addColumn('requested_by', 'text', (col) => col.notNull())
        .addColumn('pause_reason', 'text')
        .addColumn('last_error', 'text')
        .addColumn('attempts', 'integer', (col) => col.notNull().defaultTo(0))
        .addColumn('hold_until', 'timestamptz')
        .addColumn('next_run_at', 'timestamptz')
        // An export's archive in storage, and when it is removed.
        .addColumn('artifact_key', 'text')
        .addColumn('expires_at', 'timestamptz')
        .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addColumn('completed_at', 'timestamptz')
        .addCheckConstraint('personal_data_requests_kind_check', sql`kind IN ('erase', 'export')`)
        .addCheckConstraint(
            'personal_data_requests_state_check',
            sql`state IN ('requested', 'held', 'paused', 'running', 'settling', 'done', 'cancelled', 'blocked', 'expired')`,
        )
        .addCheckConstraint(
            'personal_data_requests_codes_check',
            sql`(pause_reason IS NULL OR pause_reason ~ '^[a-z0-9._-]{1,64}$') AND (last_error IS NULL OR last_error ~ '^[a-z0-9._-]{1,64}$')`,
        )
        .addCheckConstraint('personal_data_requests_attempts_check', sql`attempts >= 0`)
        .execute()

    // One OPEN request per person and kind: concurrent requests converge on it. A finished one (done, cancelled,
    // expired) has its subject nulled when done, and never blocks a new one.
    await sql`
        CREATE UNIQUE INDEX personal_data_requests_open_idx ON personal_data_requests (tenant_id, subject_user_id, kind)
        WHERE state IN ('requested', 'held', 'paused', 'running', 'settling', 'blocked')
    `.execute(db)
    // The tick's drain: rows in a state that runs, whose next run is due (the webhook deliveries' shape, 0010).
    await db.schema
        .createIndex('personal_data_requests_due_idx')
        .on('personal_data_requests')
        .columns(['state', 'next_run_at'])
        .execute()

    // SELECT/INSERT/UPDATE; no DELETE: a request is the record that an erasure or an export happened.
    await sql`GRANT SELECT, INSERT, UPDATE ON personal_data_requests TO app_user`.execute(db)
    await sql`ALTER TABLE personal_data_requests ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE personal_data_requests FORCE ROW LEVEL SECURITY`.execute(db)
    // NULLIF: unset tenant context must mean zero rows, never a cast error (see ADR-0002 spike findings).
    await sql`
        CREATE POLICY tenant_isolation ON personal_data_requests
        FOR ALL
        USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
        WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    `.execute(db)

    await sql`
        CREATE FUNCTION public.sssb_jsonb_replace_strings(doc jsonb, exact text[], folded text[], replacement text)
        RETURNS jsonb
        LANGUAGE plpgsql
        IMMUTABLE
        SET search_path = pg_catalog, pg_temp
        AS $fn$
        DECLARE
            kind text := pg_catalog.jsonb_typeof(doc);
            v_text text;
        BEGIN
            IF kind = 'string' THEN
                v_text := doc #>> '{}';
                IF v_text = ANY (exact) OR pg_catalog.lower(v_text) = ANY (folded) THEN
                    RETURN pg_catalog.to_jsonb(replacement);
                END IF;
                RETURN doc;
            ELSIF kind = 'object' THEN
                RETURN COALESCE(
                    (SELECT pg_catalog.jsonb_object_agg(e.key, public.sssb_jsonb_replace_strings(e.value, exact, folded, replacement))
                     FROM pg_catalog.jsonb_each(doc) AS e),
                    '{}'::jsonb);
            ELSIF kind = 'array' THEN
                RETURN COALESCE(
                    (SELECT pg_catalog.jsonb_agg(public.sssb_jsonb_replace_strings(e.value, exact, folded, replacement) ORDER BY e.ordinality)
                     FROM pg_catalog.jsonb_array_elements(doc) WITH ORDINALITY AS e(value, ordinality)),
                    '[]'::jsonb);
            END IF;
            -- A number, a boolean, a JSON null, or SQL NULL: unchanged.
            RETURN doc;
        END
        $fn$
    `.execute(db)

    await sql`
        CREATE FUNCTION public.sssb_erase_person(p_user_id text, p_emails text[], p_pseudonym text, p_unlinked text)
        RETURNS jsonb
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, pg_temp
        AS $fn$
        DECLARE
            v_tenant uuid := NULLIF(pg_catalog.current_setting('app.current_tenant', true), '')::uuid;
            v_emails text[];
            v_needles text[];
            v_exact text[];
            v_counts jsonb := '{}'::jsonb;
            v_rows integer;
        BEGIN
            IF v_tenant IS NULL THEN
                RAISE EXCEPTION 'sssb_erase_person: no tenant is set (app.current_tenant); run it inside withTenant'
                    USING ERRCODE = 'insufficient_privilege';
            END IF;
            IF p_pseudonym IS NULL OR p_pseudonym !~ '^erased:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               OR p_unlinked IS NULL OR p_unlinked !~ '^erased:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
                RAISE EXCEPTION 'sssb_erase_person: each replacement must be erased:<uuid>, in lower case'
                    USING ERRCODE = 'invalid_parameter_value';
            END IF;
            IF p_pseudonym = p_unlinked THEN
                RAISE EXCEPTION 'sssb_erase_person: the pseudonym and the unlinked token must differ'
                    USING ERRCODE = 'invalid_parameter_value';
            END IF;
            IF p_user_id IS NULL OR p_user_id = '' OR p_user_id ~ '^erased:' THEN
                RAISE EXCEPTION 'sssb_erase_person: the person''s id must be set, and must not be a replacement already written'
                    USING ERRCODE = 'invalid_parameter_value';
            END IF;
            IF EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(p_emails, '{}'::text[])) AS e(address)
                       WHERE e.address IS NULL OR e.address !~ '^[^@[:space:]]+@[^@[:space:]]+$') THEN
                RAISE EXCEPTION 'sssb_erase_person: every address must look like one (local@domain)'
                    USING ERRCODE = 'invalid_parameter_value';
            END IF;

            -- The addresses, lower-cased once: every address comparison below ignores case.
            v_emails := ARRAY(SELECT DISTINCT pg_catalog.lower(e.address)
                              FROM pg_catalog.unnest(COALESCE(p_emails, '{}'::text[])) AS e(address));
            v_exact := ARRAY[p_user_id];
            -- Each target as it reads inside a jsonb's text, lower-cased: a cheap pre-filter, so the walk runs only
            -- on documents that can hold a match. The walk decides; the filter only skips documents that cannot.
            v_needles := ARRAY(SELECT pg_catalog.lower(pg_catalog.btrim(pg_catalog.to_jsonb(t.target)::text, '"'))
                               FROM pg_catalog.unnest(v_exact || v_emails) AS t(target));

            -- Their own rows: deleted.
            DELETE FROM public.notifications
            WHERE tenant_id = v_tenant AND recipient_user_id = p_user_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('notifications', v_rows);

            DELETE FROM public.notification_prefs
            WHERE tenant_id = v_tenant AND user_id = p_user_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('notification_prefs', v_rows);

            -- Evidence: kept, under the findable pseudonym.
            UPDATE public.agreement_acceptances SET user_id = p_pseudonym
            WHERE tenant_id = v_tenant AND user_id = p_user_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('agreement_acceptances', v_rows);

            UPDATE public.audit_events SET
                actor_user_id = CASE WHEN actor_user_id = p_user_id THEN p_pseudonym ELSE actor_user_id END,
                subject_id = CASE WHEN subject_id = p_user_id OR pg_catalog.lower(subject_id) = ANY (v_emails)
                                  THEN p_pseudonym ELSE subject_id END,
                detail = public.sssb_jsonb_replace_strings(detail, v_exact, v_emails, p_pseudonym)
            WHERE tenant_id = v_tenant
              AND (actor_user_id = p_user_id
                   OR subject_id = p_user_id
                   OR pg_catalog.lower(subject_id) = ANY (v_emails)
                   OR (detail IS NOT NULL
                       AND EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                   WHERE pg_catalog.strpos(pg_catalog.lower(detail::text), n.needle) > 0)
                       AND public.sssb_jsonb_replace_strings(detail, v_exact, v_emails, p_pseudonym) <> detail));
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('audit_events', v_rows);

            -- References: the unlinked token.
            UPDATE public.jobs SET requested_by = p_unlinked
            WHERE tenant_id = v_tenant AND requested_by = p_user_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('jobs', v_rows);

            UPDATE public.job_schedules SET created_by = p_unlinked
            WHERE tenant_id = v_tenant AND created_by = p_user_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('job_schedules', v_rows);

            UPDATE public.webhook_endpoints SET created_by = p_unlinked
            WHERE tenant_id = v_tenant AND created_by = p_user_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('webhook_endpoints', v_rows);

            -- Mail they sent: the address unlinked, the words blanked.
            UPDATE public.inbound_emails SET from_email = p_unlinked, subject = '', body_text = '', body_html = NULL
            WHERE tenant_id = v_tenant AND pg_catalog.lower(from_email) = ANY (v_emails);
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('inbound_emails', v_rows);

            -- Other people's notifications that name them: that value unlinked.
            UPDATE public.notifications
            SET payload = public.sssb_jsonb_replace_strings(payload, v_exact, v_emails, p_unlinked)
            WHERE tenant_id = v_tenant
              AND EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                          WHERE pg_catalog.strpos(pg_catalog.lower(payload::text), n.needle) > 0)
              AND public.sssb_jsonb_replace_strings(payload, v_exact, v_emails, p_unlinked) <> payload;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('notifications_redacted', v_rows);

            RETURN v_counts;
        END
        $fn$
    `.execute(db)

    // Only app_user may run it, inside withTenant. Functions are executable by PUBLIC unless revoked.
    await sql`REVOKE ALL ON FUNCTION public.sssb_erase_person(text, text[], text, text) FROM PUBLIC`.execute(db)
    await sql`GRANT EXECUTE ON FUNCTION public.sssb_erase_person(text, text[], text, text) TO app_user`.execute(db)
}

export async function down(db: Kysely<any>): Promise<void> {
    await sql`DROP FUNCTION public.sssb_erase_person(text, text[], text, text)`.execute(db)
    await sql`DROP FUNCTION public.sssb_jsonb_replace_strings(jsonb, text[], text[], text)`.execute(db)
    await db.schema.dropTable('personal_data_requests').execute()
}
