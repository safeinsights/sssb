import { Kysely, sql } from 'kysely'
import * as m0024 from './0024_erase_held_notices'

/**
 * The people directory (safeinsights/sssb#474): a name, and a verified address, for each person in each team they acted
 * in, recorded from their OWN session, never from a listing of the identity provider's users (on an instance several
 * products share, a listing would copy every product's people into the app, and would tell an app's admin whether an
 * address has an account anywhere on it). What fills it, and who may read it, come in #474's later changes; this
 * migration is the store, and its erasure.
 *
 * ── `people_directory` ──────────────────────────────────────────────────────────────────────────────────────────
 * One row per person per team: `(tenant_id, org_id, user_id)` is unique, for an upsert to converge on. TENANT-scoped
 * by the standard policy, FORCED. The team is a column, not a policy: the database lets a request of the tenant read
 * every team's rows, so keeping a name inside its team is the reader's to do, by `org_id`.
 *
 * - `user_id`: the identity provider's id of a person. Never empty and never holding a `:` (CHECK), so no machine, no
 *   `system:` writer and no erased person's pseudonym is ever a row.
 * - `provider_org_id`: the team's binding to the identity provider's organization when the row was written (0026), or
 *   null under a fixed org source, which has no provider organizations. Kept so that a reader can show a row only
 *   while it equals the team's binding now: when an operator rebinds a team to another provider organization, its new
 *   members must not read the people the old one placed there. Nothing deletes those rows on a rebind: a trigger fired
 *   by the operator's UPDATE would run as the owner with no tenant set, which the forced policy shows no rows
 *   (../rls-coverage.ts, on FORCE). They stay for an erasure or the team's deletion.
 * - `name`: null when the session had none; at most 200 characters (CHECK).
 * - `email`: the session's primary address only while the identity provider says it is verified, else null: an
 *   unverified address is whatever whoever signed up typed. Shaped like an address (CHECK). No history is kept: a new
 *   address replaces the old one.
 * - `first_seen_at`, `last_seen_at`: when the person was first and last recorded in the team.
 *
 * `(tenant_id, org_id)` references the team in the row's own tenant (0018's unique pair), since a foreign key checks no
 * policy, and cascades on the team's deletion: the rows say who acted in a team, and go with it. `app_user` gets SELECT
 * and INSERT, UPDATE of `name`, `email`, `provider_org_id` and `last_seen_at` alone (what a later sighting changes; a
 * request can never move a row to another person, team or tenant, nor rewrite when it was first seen), and no DELETE:
 * nothing on the request path removes a row, and the person's erasure deletes theirs through `sssb_erase_person`.
 *
 * ── `sssb_erase_person` ──────────────────────────────────────────────────────────────────────────────────────────
 * Replaced again, from the body 0024 wrote (0023 documents what it bounds and what it does per table), every guard,
 * its signature, its privileges and its other keys unchanged. One thing differs: it DELETES the person's
 * `people_directory` rows in the tenant (every team, every binding), and clears one of their addresses from any other
 * account's row, filtering `tenant_id` explicitly as every statement there does (a superuser owner skips even forced
 * row-level security), and counts both under `people_directory`.
 *
 * It names the objects it touches (the order-independence rule in ./index.ts). `down` puts 0024's function back before
 * it drops the table, since the function would otherwise name a table that no longer exists.
 */
export async function up(db: Kysely<any>): Promise<void> {
    await db.schema
        .createTable('people_directory')
        .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
        .addColumn('tenant_id', 'uuid', (col) => col.notNull().references('tenants.id'))
        .addColumn('org_id', 'uuid', (col) => col.notNull())
        .addColumn('user_id', 'text', (col) => col.notNull())
        .addColumn('provider_org_id', 'text')
        .addColumn('name', 'text')
        .addColumn('email', 'text')
        .addColumn('first_seen_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addColumn('last_seen_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addUniqueConstraint('people_directory_person_unique', ['tenant_id', 'org_id', 'user_id'])
        // The team is the row's own tenant's: a foreign key checks no policy, so `org_id` alone would let a row of one
        // tenant point at another's team (and go when that team is deleted). 0018's unique pair is what it references.
        .addForeignKeyConstraint(
            'people_directory_org_fk',
            ['tenant_id', 'org_id'],
            'organizations',
            ['tenant_id', 'id'],
            (fk) => fk.onDelete('cascade'),
        )
        .addCheckConstraint('people_directory_user_check', sql`user_id <> '' AND strpos(user_id, ':') = 0`)
        .addCheckConstraint('people_directory_name_check', sql`name IS NULL OR char_length(name) BETWEEN 1 AND 200`)
        .addCheckConstraint(
            'people_directory_email_check',
            sql`email IS NULL OR (char_length(email) <= 320 AND email ~ '^[^@[:space:]]+@[^@[:space:]]+$')`,
        )
        .addCheckConstraint('people_directory_seen_check', sql`last_seen_at >= first_seen_at`)
        .execute()

    // SELECT and INSERT; UPDATE of what a later sighting changes, and nothing else; no DELETE (the header says why).
    await sql`GRANT SELECT, INSERT ON people_directory TO app_user`.execute(db)
    await sql`GRANT UPDATE (name, email, provider_org_id, last_seen_at) ON people_directory TO app_user`.execute(db)
    await sql`ALTER TABLE people_directory ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE people_directory FORCE ROW LEVEL SECURITY`.execute(db)
    // NULLIF: unset tenant context must mean zero rows, never a cast error (see ADR-0002 spike findings).
    await sql`
        CREATE POLICY tenant_isolation ON people_directory
        FOR ALL
        USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
        WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    `.execute(db)

    await sql`
        CREATE OR REPLACE FUNCTION public.sssb_erase_person(p_user_id text, p_emails text[], p_pseudonym text, p_unlinked text)
        RETURNS jsonb
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, pg_temp
        AS $fn$
        DECLARE
            v_tenant uuid := NULLIF(pg_catalog.current_setting('app.current_tenant', true), '')::uuid;
            v_request uuid;
            v_emails text[];
            v_needles text[];
            v_exact text[];
            v_counts jsonb := '{}'::jsonb;
            v_rows integer;
            v_directory integer;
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
            -- and these replacements: every call is tied to a row app_user cannot delete. Its id is the one the notices
            -- of its hold carry. The pseudonym is unique in the tenant, so at most one request matches.
            SELECT r.id INTO v_request FROM public.personal_data_requests r
            WHERE r.tenant_id = v_tenant AND r.kind = 'erase' AND r.state IN ('running', 'settling')
              AND r.subject_user_id = p_user_id AND r.pseudonym = p_pseudonym AND r.unlinked = p_unlinked
              AND v_emails <@ ARRAY(SELECT pg_catalog.lower(s.address)
                                    FROM pg_catalog.unnest(COALESCE(r.subject_emails, '{}'::text[])) AS s(address));
            IF v_request IS NULL THEN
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

            -- Their own rows: deleted. So are the notices of THIS erasure's hold, in other people's inboxes: once it
            -- runs they have no purpose, and the request's id in each would join the unlinked token that replaces the
            -- address (below) to the request's pseudonym. Both are rows deleted from notifications, counted as one.
            DELETE FROM public.notifications
            WHERE tenant_id = v_tenant
              AND (recipient_user_id = p_user_id
                   OR (kind = 'personal-data.erasure-held' AND payload ->> 'requestId' = v_request::text));
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('notifications', v_rows);

            DELETE FROM public.notification_prefs
            WHERE tenant_id = v_tenant AND user_id = p_user_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('notification_prefs', v_rows);

            -- Their directory rows (0028): the name and verified address their own sessions recorded, in each team
            -- they acted in, under any binding. Purely theirs, so deleted. Another account's row holding one of their
            -- addresses (an earlier account of theirs, say): the address cleared, the row kept. Both are rows changed in
            -- the table, counted as one.
            DELETE FROM public.people_directory
            WHERE tenant_id = v_tenant AND user_id = p_user_id;
            GET DIAGNOSTICS v_directory = ROW_COUNT;
            UPDATE public.people_directory SET email = NULL
            WHERE tenant_id = v_tenant AND user_id <> p_user_id AND pg_catalog.lower(email) = ANY (v_emails);
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('people_directory', v_directory + v_rows);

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

            -- Requests: their finished ones forget them (by their id: an address another person shares names that person
            -- too); the one running keeps its subject until it is done. A done export of theirs loses its subject here,
            -- so the request service removes its copy before it erases.
            UPDATE public.personal_data_requests SET
                subject_user_id = CASE WHEN state IN ('done', 'cancelled', 'expired') AND subject_user_id = p_user_id
                                       THEN NULL ELSE subject_user_id END,
                subject_emails = CASE WHEN state IN ('done', 'cancelled', 'expired') AND subject_user_id = p_user_id
                                      THEN NULL ELSE subject_emails END,
                unlinked = CASE WHEN state IN ('done', 'cancelled', 'expired') AND subject_user_id = p_user_id
                                THEN NULL ELSE unlinked END,
                requested_by = CASE WHEN requested_by = p_user_id THEN p_pseudonym ELSE requested_by END
            WHERE tenant_id = v_tenant
              AND (requested_by = p_user_id
                   OR (state IN ('done', 'cancelled', 'expired') AND subject_user_id = p_user_id));
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('personal_data_requests', v_rows);

            RETURN v_counts;
        END
        $fn$
    `.execute(db)

    await sql`REVOKE ALL ON FUNCTION public.sssb_erase_person(text, text[], text, text) FROM PUBLIC`.execute(db)
    await sql`GRANT EXECUTE ON FUNCTION public.sssb_erase_person(text, text[], text, text) TO app_user`.execute(db)
}

export async function down(db: Kysely<any>): Promise<void> {
    await m0024.up(db)
    await db.schema.dropTable('people_directory').execute()
}
