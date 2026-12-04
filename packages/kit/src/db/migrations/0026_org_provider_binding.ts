import { Kysely, sql } from 'kysely'

/**
 * Binds an org row to the identity provider's organization by the provider's id, not its slug
 * (safeinsights/sssb#438).
 *
 * Under the provider org source (`params.auth.orgSource` `'provider'`) the auth port named an org by the slug the
 * provider's organization holds, and nothing else. A row whose slug no provider org held yet (the operator org before
 * the operator created it in the provider) was then claimed by whoever first made a provider org with that slug, and
 * its creator, an admin of it, stood in the row. `provider_org_id` is the provider's id for the one organization the
 * row stands for; the auth port (../../adapters/configured-auth.ts) gives a person standing in an org only through the
 * provider org bound to it, and a row with no id gives standing to nobody.
 *
 * - NULL is unbound: every row that exists before this migration, and any row inserted without one. An operator binds
 *   it as the table's owner (the cutover row `auth-org-binding`); no request ever writes the column (see the grants
 *   below), so a row is never bound by a request and never rebound by one. (A simulated world's seed, its owner, binds
 *   its own unbound rows: ../seed.ts.)
 * - UNIQUE across the whole table, every tenant: one provider organization stands for at most one row, so a provider
 *   org bound in one tenant can never also stand in another's. Postgres keeps many NULLs under a unique constraint.
 * - CHECK: an id is a non-empty string of at most 255 characters, so an empty
 *   string can never read as bound.
 * - `app_user` gets no grant on the column, neither INSERT nor UPDATE: the column grants of 0018 (`INSERT (tenant_id,
 *   slug, name)`, `UPDATE (name)`) are unchanged, so a request can neither bind a row, new or old, nor change a binding.
 *   Binding is the owner's alone. (Granting INSERT would let one tenant's request bind a row of its own to the id of
 *   another tenant's provider organization first, which the unique constraint would then keep that tenant's operator
 *   from binding.)
 * - The read is unchanged: `organizations_read` is `USING (true)`, and table-level SELECT (0003) covers a new column.
 *
 * It names the one table it touches (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<any>): Promise<void> {
    await sql`
        ALTER TABLE organizations ADD COLUMN provider_org_id text
        CONSTRAINT organizations_provider_org_id_check
        CHECK (provider_org_id IS NULL OR (length(provider_org_id) BETWEEN 1 AND 255))
    `.execute(db)
    await sql`
        ALTER TABLE organizations ADD CONSTRAINT organizations_provider_org_id_unique UNIQUE (provider_org_id)
    `.execute(db)
    // A database that ran this migration while it still granted `app_user` INSERT on the column (before it was released)
    // loses the grant here: a no-op everywhere else.
    await sql`REVOKE INSERT (provider_org_id) ON organizations FROM app_user`.execute(db)
}

export async function down(db: Kysely<any>): Promise<void> {
    await sql`ALTER TABLE organizations DROP CONSTRAINT organizations_provider_org_id_unique`.execute(db)
    await sql`ALTER TABLE organizations DROP COLUMN provider_org_id`.execute(db)
}
