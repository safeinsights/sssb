import { Kysely, sql } from 'kysely'

/**
 * An org's display time zone (safeinsights/sssb#454): the org layer of the display zone, between a person's own
 * setting and the deployment's default (`@sssb/kit/core/time-zone`). Display only: every stored instant stays UTC.
 *
 * - NULL is "not set": every row that exists before this migration, and any row inserted without one. With it null
 *   the deployment's default applies, and with that unset too, SSSB renders as it did before.
 * - CHECK: an IANA name's shape (`Area/Location`, or one word such as `UTC`) of at most 64 characters, the pattern and
 *   bound `@sssb/kit/core/time-zone` holds a value to. Postgres cannot ask the runtime which names exist, so
 *   `setOrgTimeZone` (../org-time-zone.ts) checks that before it writes; the CHECK keeps an offset or a long string out
 *   of the column whatever writes it.
 * - `app_user` may UPDATE the column, beside the name (0018): the org's admins set it from a request. The existing
 *   `organizations_tenant_update` policy keeps the write in the request's tenant, as for a rename; WHICH person may
 *   set it is an authorization decision (`authorize(user, orgId, 'update', { type: 'Org', orgId })`, an org admin).
 *   It is not in the INSERT grant: a new team starts with none.
 * - The read is unchanged: `organizations_read` is `USING (true)`, and table-level SELECT (0003) covers a new column.
 *
 * It names the one table it touches (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<any>): Promise<void> {
    await sql`
        ALTER TABLE organizations ADD COLUMN time_zone text
        CONSTRAINT organizations_time_zone_check
        CHECK (
            time_zone IS NULL
            OR (length(time_zone) BETWEEN 1 AND 64 AND time_zone ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$')
        )
    `.execute(db)
    await sql`GRANT UPDATE (time_zone) ON organizations TO app_user`.execute(db)
}

export async function down(db: Kysely<any>): Promise<void> {
    await sql`REVOKE UPDATE (time_zone) ON organizations FROM app_user`.execute(db)
    await sql`ALTER TABLE organizations DROP COLUMN time_zone`.execute(db)
}
