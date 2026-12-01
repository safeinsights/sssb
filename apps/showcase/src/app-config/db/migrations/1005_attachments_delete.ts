import { Kysely, sql } from 'kysely'

/**
 * Grants `app_user` DELETE on `attachments`, the grant 1003 left for the first path that deletes one. That path is
 * erasure (../../personal-data.ts): a person's own unconfirmed (`pending`) uploads are theirs alone, so erasing them
 * deletes the file and its row. An attachment is not append-only by design (1003 withheld DELETE only because nothing
 * deleted yet), so a plain grant fits here, under the tenant policy 1003 set, rather than a generated eraser. The RLS
 * proofs (../rls-proofs.ts) prove a scoped DELETE lands in its own tenant only.
 */
export async function up(db: Kysely<any>): Promise<void> {
    await sql`GRANT DELETE ON attachments TO app_user`.execute(db)
}

export async function down(db: Kysely<any>): Promise<void> {
    await sql`REVOKE DELETE ON attachments FROM app_user`.execute(db)
}
