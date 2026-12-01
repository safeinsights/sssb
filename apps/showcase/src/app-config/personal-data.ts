import type { AppPersonalData, PersonalDataHookContext, PersonalDataHookOutcome } from '@sssb/kit/core/personal-data'

/**
 * The desk's PERSONAL-DATA INVENTORY (the seam side of packages/kit/src/core/personal-data.ts, ADR-0016): every table
 * its migrations create, and what erasing a person does to each. A desk is a work tool, so the records are the team's:
 * they stay, and the person is cut out of them.
 *
 * - `tickets`: a ticket assigned to the person goes back to the queue, unassigned (`null`), since an erased agent can
 *   work nothing.
 * - `escalations`: who raised one and who decided it are part of an auditable decision, so both become the evidence
 *   pseudonym, which the operators can find again on a dispute. `app_user` holds UPDATE on the table, so no generated
 *   eraser is needed.
 * - `attachments` are rows tied to stored files, so the `erase` hook covers them: the person's own unconfirmed
 *   (`pending`) uploads are theirs alone, and go, file and row; a confirmed one is the team's record and stays, its
 *   uploader pseudonymised. Migration 1005 grants `app_user` the DELETE that takes.
 * - The policy: a person's own request waits for an operator's approval (work accounts), holds for seven days, and the
 *   person's team admins and the operators are told, so a team can pause it to take over the person's work first.
 *
 * Types only here: packages/kit/src/core/abilities.ts reads the policy, and the static demo bundles it. The hook
 * reaches the database and storage through the context it is handed.
 */
export const personalData: AppPersonalData = {
    policy: { selfErase: 'request', holdDays: 7, notifyDuringHold: 'team-admins', selfExport: true },
    tables: [
        {
            table: 'tickets',
            match: { assignee_user_id: 'id' },
            erase: { assignee_user_id: 'null' },
            rows: 'keep',
            export: { section: 'tickets', columns: ['id', 'org_id', 'ref', 'subject', 'status', 'created_at'] },
        },
        {
            table: 'escalations',
            match: { created_by_user_id: 'id', decided_by_user_id: 'id' },
            erase: { created_by_user_id: 'pseudonym', decided_by_user_id: 'pseudonym' },
            rows: 'keep',
            export: {
                section: 'escalations',
                columns: ['id', 'requester_org_id', 'responder_org_id', 'subject', 'body', 'status', 'created_at'],
            },
        },
    ],
    noPersonalData: [],
    covers: ['attachments'],
    erase: eraseAttachments,
}

/**
 * How long an upload target lives (seconds): the storage adapters' own, not exported by either (`UPLOAD_EXPIRES_SECONDS`
 * in packages/kit/src/adapters/real/s3-storage.ts, `UPLOAD_TARGET_TTL_SECONDS` in packages/kit/src/adapters/fake/storage.ts,
 * both 900), mirrored here, since this module must not load a storage adapter. POST /api/attachments mints the target
 * BEFORE it writes the pending row, so a row older than this has a target that can no longer be used.
 */
const UPLOAD_TARGET_LIFETIME_MS = 900 * 1000

/**
 * The person's attachments. Idempotent, as the hook must be: every run, the settle pass too, finds what is left.
 *
 * Files before rows: a row deleted first would leave its file with no row to find it by, for good. A pending upload's
 * file is deleted on every pass; its row goes only once the upload target is past its lifetime. A younger one could
 * still be used to upload the file after this deletes it, so its row is kept (its uploader pseudonymised, like every
 * row of the person's) for a later pass to delete the file again and then the row: on the settle pass the hook answers
 * `pending` while it keeps such a row, so the erasure ends only once no upload of the person's can still land. A
 * storage `none` app has no files, so then only the rows go, by the same rule. A confirmed attachment keeps its file,
 * and its uploader becomes the evidence pseudonym.
 */
async function eraseAttachments({
    subject,
    db,
    storage,
    now,
    pass,
}: PersonalDataHookContext): Promise<PersonalDataHookOutcome> {
    const { tenantId, userId, pseudonym } = subject
    // The person's, or kept by an earlier pass and since pseudonymised.
    const pending = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('attachments')
            .select(['id', 'storage_key', 'created_at'])
            .where('tenant_id', '=', tenantId)
            .where('uploaded_by_user_id', 'in', [userId, pseudonym])
            .where('status', '=', 'pending')
            .execute(),
    )
    const lapsed = pending.filter(
        (row) => new Date(row.created_at).getTime() <= now.getTime() - UPLOAD_TARGET_LIFETIME_MS,
    )
    if (pending.length > 0) {
        if (storage) await storage.delete(pending.map((row) => row.storage_key))
        if (lapsed.length > 0) {
            await db.withTenant(tenantId, (trx) =>
                trx
                    .deleteFrom('attachments')
                    .where('tenant_id', '=', tenantId)
                    .where(
                        'id',
                        'in',
                        lapsed.map((row) => row.id),
                    )
                    .where('status', '=', 'pending')
                    .execute(),
            )
        }
    }
    await db.withTenant(tenantId, (trx) =>
        trx
            .updateTable('attachments')
            .set({ uploaded_by_user_id: pseudonym })
            .where('tenant_id', '=', tenantId)
            .where('uploaded_by_user_id', '=', userId)
            .execute(),
    )
    // A kept row's target can still be used: the erasure is not done until it lapses (the first pass goes on to the
    // account, and the settle pass comes back for it).
    return pass === 'settle' && lapsed.length < pending.length ? 'pending' : 'done'
}
