import { Kysely } from 'kysely'

/**
 * The index that makes a team's audit trail pageable (../audit-list.ts, safeinsights/sssb#473).
 *
 * A page of the list reads `WHERE tenant_id = … AND org_id = … AND (at, id) < ($1, $2) ORDER BY at DESC, id DESC
 * LIMIT n`, plus the list's filters. Until now `audit_events` had only `audit_events_org_id_idx` on `(org_id)`, so
 * every page sorted the org's whole trail before taking n rows, and a trail grows by a row per audited change for as
 * long as it is kept. The column order mirrors the query, as the keyset recipe's indexes do: the equality columns
 * first (`tenant_id` too, which the RLS policy adds to every statement), then the ordering pair in the direction the
 * walk reads it, so Postgres starts at the cursor and reads forward with no sort.
 *
 * Named `audit_events_org_at_id_idx`, not after the `<table>_keyset_idx` convention, on purpose: an app that paged its
 * own trail before the kit did may have built `audit_events_keyset_idx` itself, and a plain `CREATE INDEX` of that
 * name would fail its upgrade. Such an app drops its own once this one exists (its changeset, `.changeset/audit-events-org-at-id-index.md`, says so).
 *
 * A plain `CREATE INDEX`, not `CONCURRENTLY`, which cannot run inside the migrator's transaction: inserts into
 * `audit_events` wait while it builds. It names the one object it creates, so it has the same effect before or after
 * an app's migrations (the order-independence rule in ./index.ts). Not unique: rows written in one transaction share
 * one `at`, which is why `id` is in the key at all.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
    await db.schema
        .createIndex('audit_events_org_at_id_idx')
        .on('audit_events')
        .columns(['tenant_id', 'org_id', 'at desc', 'id desc'])
        .execute()
}

export async function down(db: Kysely<unknown>): Promise<void> {
    await db.schema.dropIndex('audit_events_org_at_id_idx').execute()
}
