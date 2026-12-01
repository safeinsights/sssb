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
 *   `cancelled` or `expired`, and the partial unique index `personal_data_requests_open_idx` holds one open request per
 *   person and kind, which concurrent requests converge on (`@sssb/kit/db/personal-data`).
 * - `subject_user_id` and `subject_emails` name the person. The request helpers null them when the request is done, and
 *   `sssb_erase_person` nulls them on the person's other finished requests.
 * - `pseudonym` (the evidence pseudonym, findable again through the replay log) and `unlinked` (the random token nothing
 *   finds again) are what an erasure writes in the person's place. Each is unique in the tenant, and they differ, so
 *   two people can never share one; the helpers null `unlinked` when the request is done, so the row does not tie the
 *   token back to the pseudonym.
 * - `pause_reason` and `last_error` are short codes, never free text (CHECK: at most 64 characters of `[a-z0-9._-]`).
 * - `attempts`, `hold_until`, `next_run_at`: the resume schedule. The due index serves the tick's drain.
 * - `artifact_key`, `expires_at`: an export's archive in storage, and when it goes.
 *
 * ── `sssb_jsonb_replace_strings(doc, exact, folded, replacement, depth)` ────────────────────────────────────────────
 * `doc` with every STRING VALUE, at any depth, that equals one of `exact` (as written) or one of `folded` (lower-case,
 * compared ignoring case) replaced by `replacement`. Object keys, numbers, booleans and nulls are never touched, and
 * neither is a string that merely contains a target. It RAISES on a document nested more than 32 levels deep, which no
 * writer of SSSB's produces, rather than recurse without bound. IMMUTABLE and side-effect free, so it is left executable
 * by PUBLIC (the Postgres default): it reads and writes nothing.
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
 * - both replacements must be `erased:<uuid>` (lower-case) and differ; the id must be set, must not be a replacement
 *   (so a pseudonym already written is never swapped for another) and must not hold a `:` (a machine actor's id, such as
 *   `system:inbound-email`, never a person's); every address must look like one (`x@y`, no spaces);
 * - it runs only for an ERASE REQUEST of this tenant in `running` or `settling` that names exactly this person, every
 *   one of these addresses and both of these replacements. A call is therefore always tied to a row `app_user` cannot
 *   delete, and each replacement, unique in the tenant, to one person;
 * - every comparison is equality, never a pattern: the id exactly, addresses ignoring case;
 * - it is idempotent: what it writes no longer matches, so a second call changes nothing and reports zeros.
 *
 * Per table:
 * - `notifications` to the person, and their `notification_prefs`: deleted (their own rows);
 * - `agreement_acceptances`: kept; `user_id` equal to the id → the pseudonym (evidence), and any string value in any
 *   row's `metadata` equal to the id or an address → the pseudonym;
 * - `audit_events`: kept; `actor_user_id` and `subject_id` equal to the id or an address → the pseudonym, and any string
 *   value in `detail` equal to the id or an address → the pseudonym;
 * - `jobs`: `requested_by` equal to the id → the unlinked token, and any string value in `payload` equal to the id or an
 *   address → the unlinked token (the rows stay: a job's `retry_of` chain keeps pointing at them);
 * - `job_schedules.created_by`, `webhook_endpoints.created_by` → the unlinked token;
 * - `webhook_deliveries`: any string value in `payload` equal to the id or an address → the unlinked token;
 * - `inbound_emails` from one of their addresses: `from_email` → the unlinked token, `subject` and `body_text` blanked
 *   to `''`, `body_html` and `error` NULL; and `to_email` equal to one of their addresses → the unlinked token;
 * - other people's `notifications`: any string value in `payload` equal to the id or an address → the unlinked token;
 * - `personal_data_requests`: on the person's other FINISHED requests the subject's id and addresses are nulled, and
 *   `requested_by` equal to the id → the pseudonym on every request (the running one keeps its subject until done).
 *
 * Not reached: free text (`job_status_changes.message`, `jobs.error`, another sender's mail, a string in a detail or a
 * payload that merely CONTAINS the id or an address). Equality is what keeps the eraser from rewriting what is not the
 * person's; what a writer puts in free text is the writer's to keep free of personal data.
 *
 * Its SQL is written out here, not generated, so the function this migration created on a database stays the function
 * a fresh database gets. A later change is a new migration that replaces it.
 *
 * It names every object it touches (the order-independence rule in ./index.ts): the new table, its indexes and policy,
 * the two functions, and the framework tables the eraser writes, which every database already has by 0023.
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
        .addCheckConstraint(
            'personal_data_requests_replacements_check',
            sql`pseudonym IS NULL OR unlinked IS NULL OR pseudonym <> unlinked`,
        )
        .execute()

    // One OPEN request per person and kind: concurrent requests converge on it. A finished one (done, cancelled,
    // expired) never blocks a new one.
    await sql`
        CREATE UNIQUE INDEX personal_data_requests_open_idx ON personal_data_requests (tenant_id, subject_user_id, kind)
        WHERE state IN ('requested', 'held', 'paused', 'running', 'settling', 'blocked')
    `.execute(db)
    // Each replacement belongs to one request: two people can never be merged under one token.
    await sql`
        CREATE UNIQUE INDEX personal_data_requests_pseudonym_idx ON personal_data_requests (tenant_id, pseudonym)
        WHERE pseudonym IS NOT NULL
    `.execute(db)
    await sql`
        CREATE UNIQUE INDEX personal_data_requests_unlinked_idx ON personal_data_requests (tenant_id, unlinked)
        WHERE unlinked IS NOT NULL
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
        CREATE FUNCTION public.sssb_jsonb_replace_strings(
            doc jsonb, exact text[], folded text[], replacement text, depth integer DEFAULT 0)
        RETURNS jsonb
        LANGUAGE plpgsql
        IMMUTABLE
        SET search_path = pg_catalog, pg_temp
        AS $fn$
        DECLARE
            kind text := pg_catalog.jsonb_typeof(doc);
            v_text text;
        BEGIN
            IF depth > 32 THEN
                RAISE EXCEPTION 'sssb_jsonb_replace_strings: the document is nested more than 32 levels deep'
                    USING ERRCODE = 'program_limit_exceeded';
            END IF;
            IF kind = 'string' THEN
                v_text := doc #>> '{}';
                IF v_text = ANY (exact) OR pg_catalog.lower(v_text) = ANY (folded) THEN
                    RETURN pg_catalog.to_jsonb(replacement);
                END IF;
                RETURN doc;
            ELSIF kind = 'object' THEN
                RETURN COALESCE(
                    (SELECT pg_catalog.jsonb_object_agg(
                                e.key, public.sssb_jsonb_replace_strings(e.value, exact, folded, replacement, depth + 1))
                     FROM pg_catalog.jsonb_each(doc) AS e),
                    '{}'::jsonb);
            ELSIF kind = 'array' THEN
                RETURN COALESCE(
                    (SELECT pg_catalog.jsonb_agg(
                                public.sssb_jsonb_replace_strings(e.value, exact, folded, replacement, depth + 1)
                                ORDER BY e.ordinality)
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
            IF p_user_id IS NULL OR p_user_id = '' OR p_user_id ~ '^erased:' OR pg_catalog.strpos(p_user_id, ':') > 0 THEN
                RAISE EXCEPTION 'sssb_erase_person: the person''s id must be set, must not be a replacement already written, and must not be a machine actor''s (no colon)'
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

            -- Only for an erase request of this tenant, running or settling, that names this person, these addresses
            -- and these replacements: every call is tied to a row app_user cannot delete.
            IF NOT EXISTS (
                SELECT 1 FROM public.personal_data_requests r
                WHERE r.tenant_id = v_tenant AND r.kind = 'erase' AND r.state IN ('running', 'settling')
                  AND r.subject_user_id = p_user_id AND r.pseudonym = p_pseudonym AND r.unlinked = p_unlinked
                  AND v_emails <@ ARRAY(SELECT pg_catalog.lower(s.address)
                                        FROM pg_catalog.unnest(COALESCE(r.subject_emails, '{}'::text[])) AS s(address))
            ) THEN
                RAISE EXCEPTION 'sssb_erase_person: no running erase request of this tenant names this person, these addresses and these replacements'
                    USING ERRCODE = 'insufficient_privilege';
            END IF;

            v_exact := ARRAY[p_user_id];
            -- Each target as it reads inside a jsonb's text, lower-cased: a cheap pre-filter, so the walk runs only
            -- on documents that can hold a match. The walk decides; the filter only skips documents that cannot. Each
            -- use puts the two in one CASE, which the planner cannot split: as two ANDed conditions it would run the
            -- walk on every row first, and one deep document of anyone's would fail every erasure in the tenant.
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
            UPDATE public.agreement_acceptances SET
                user_id = CASE WHEN user_id = p_user_id THEN p_pseudonym ELSE user_id END,
                metadata = CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                   WHERE pg_catalog.strpos(pg_catalog.lower(metadata::text), n.needle) > 0)
                       THEN public.sssb_jsonb_replace_strings(metadata, v_exact, v_emails, p_pseudonym)
                       ELSE metadata END
            WHERE tenant_id = v_tenant
              AND (user_id = p_user_id
                   OR CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                       WHERE pg_catalog.strpos(pg_catalog.lower(metadata::text), n.needle) > 0)
                           THEN public.sssb_jsonb_replace_strings(metadata, v_exact, v_emails, p_pseudonym) <> metadata
                           ELSE false END);
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('agreement_acceptances', v_rows);

            UPDATE public.audit_events SET
                actor_user_id = CASE WHEN actor_user_id = p_user_id OR pg_catalog.lower(actor_user_id) = ANY (v_emails)
                                     THEN p_pseudonym ELSE actor_user_id END,
                subject_id = CASE WHEN subject_id = p_user_id OR pg_catalog.lower(subject_id) = ANY (v_emails)
                                  THEN p_pseudonym ELSE subject_id END,
                detail = CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                   WHERE pg_catalog.strpos(pg_catalog.lower(detail::text), n.needle) > 0)
                       THEN public.sssb_jsonb_replace_strings(detail, v_exact, v_emails, p_pseudonym)
                       ELSE detail END
            WHERE tenant_id = v_tenant
              AND (actor_user_id = p_user_id
                   OR pg_catalog.lower(actor_user_id) = ANY (v_emails)
                   OR subject_id = p_user_id
                   OR pg_catalog.lower(subject_id) = ANY (v_emails)
                   OR CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                       WHERE pg_catalog.strpos(pg_catalog.lower(detail::text), n.needle) > 0)
                           THEN public.sssb_jsonb_replace_strings(detail, v_exact, v_emails, p_pseudonym) <> detail
                           ELSE false END);
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('audit_events', v_rows);

            -- References: the unlinked token.
            UPDATE public.jobs SET
                requested_by = CASE WHEN requested_by = p_user_id THEN p_unlinked ELSE requested_by END,
                payload = CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                   WHERE pg_catalog.strpos(pg_catalog.lower(payload::text), n.needle) > 0)
                       THEN public.sssb_jsonb_replace_strings(payload, v_exact, v_emails, p_unlinked)
                       ELSE payload END
            WHERE tenant_id = v_tenant
              AND (requested_by = p_user_id
                   OR CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                       WHERE pg_catalog.strpos(pg_catalog.lower(payload::text), n.needle) > 0)
                           THEN public.sssb_jsonb_replace_strings(payload, v_exact, v_emails, p_unlinked) <> payload
                           ELSE false END);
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

            UPDATE public.webhook_deliveries
            SET payload = public.sssb_jsonb_replace_strings(payload, v_exact, v_emails, p_unlinked)
            WHERE tenant_id = v_tenant
              AND CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                   WHERE pg_catalog.strpos(pg_catalog.lower(payload::text), n.needle) > 0)
                       THEN public.sssb_jsonb_replace_strings(payload, v_exact, v_emails, p_unlinked) <> payload
                       ELSE false END;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('webhook_deliveries', v_rows);

            -- Mail they sent: the address unlinked, the words blanked. Mail to one of their addresses: that address
            -- unlinked, the sender's words kept.
            UPDATE public.inbound_emails SET
                subject = CASE WHEN pg_catalog.lower(from_email) = ANY (v_emails) THEN '' ELSE subject END,
                body_text = CASE WHEN pg_catalog.lower(from_email) = ANY (v_emails) THEN '' ELSE body_text END,
                body_html = CASE WHEN pg_catalog.lower(from_email) = ANY (v_emails) THEN NULL ELSE body_html END,
                error = CASE WHEN pg_catalog.lower(from_email) = ANY (v_emails) THEN NULL ELSE error END,
                from_email = CASE WHEN pg_catalog.lower(from_email) = ANY (v_emails) THEN p_unlinked ELSE from_email END,
                to_email = CASE WHEN pg_catalog.lower(to_email) = ANY (v_emails) THEN p_unlinked ELSE to_email END
            WHERE tenant_id = v_tenant
              AND (pg_catalog.lower(from_email) = ANY (v_emails) OR pg_catalog.lower(to_email) = ANY (v_emails));
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('inbound_emails', v_rows);

            -- Other people's notifications that name them: that value unlinked.
            UPDATE public.notifications
            SET payload = public.sssb_jsonb_replace_strings(payload, v_exact, v_emails, p_unlinked)
            WHERE tenant_id = v_tenant
              AND CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                   WHERE pg_catalog.strpos(pg_catalog.lower(payload::text), n.needle) > 0)
                       THEN public.sssb_jsonb_replace_strings(payload, v_exact, v_emails, p_unlinked) <> payload
                       ELSE false END;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('notifications_redacted', v_rows);

            -- Requests: their finished ones forget them; the one running keeps its subject until it is done.
            UPDATE public.personal_data_requests SET
                subject_user_id = CASE WHEN state IN ('done', 'cancelled', 'expired') AND (
                                           subject_user_id = p_user_id
                                           OR EXISTS (SELECT 1 FROM pg_catalog.unnest(subject_emails) AS s(address)
                                                      WHERE pg_catalog.lower(s.address) = ANY (v_emails)))
                                       THEN NULL ELSE subject_user_id END,
                subject_emails = CASE WHEN state IN ('done', 'cancelled', 'expired') AND (
                                          subject_user_id = p_user_id
                                          OR EXISTS (SELECT 1 FROM pg_catalog.unnest(subject_emails) AS s(address)
                                                     WHERE pg_catalog.lower(s.address) = ANY (v_emails)))
                                      THEN NULL ELSE subject_emails END,
                unlinked = CASE WHEN state IN ('done', 'cancelled', 'expired') AND (
                                    subject_user_id = p_user_id
                                    OR EXISTS (SELECT 1 FROM pg_catalog.unnest(subject_emails) AS s(address)
                                               WHERE pg_catalog.lower(s.address) = ANY (v_emails)))
                                THEN NULL ELSE unlinked END,
                requested_by = CASE WHEN requested_by = p_user_id THEN p_pseudonym ELSE requested_by END
            WHERE tenant_id = v_tenant
              AND (requested_by = p_user_id
                   OR (state IN ('done', 'cancelled', 'expired') AND (
                           subject_user_id = p_user_id
                           OR EXISTS (SELECT 1 FROM pg_catalog.unnest(subject_emails) AS s(address)
                                      WHERE pg_catalog.lower(s.address) = ANY (v_emails)))));
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('personal_data_requests', v_rows);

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
    await sql`DROP FUNCTION public.sssb_jsonb_replace_strings(jsonb, text[], text[], text, integer)`.execute(db)
    await db.schema.dropTable('personal_data_requests').execute()
}
