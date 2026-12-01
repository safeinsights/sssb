import type { AppPersonalData, PersonalDataHookContext } from '@sssb/kit/core/personal-data'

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
 * The person's attachments. Idempotent, as the hook must be: every run, the settle pass too, finds what is left.
 *
 * Files before rows: a row deleted first would leave its file with no row to find it by, for good. A storage `none`
 * app has no files, so then only the rows go. A confirmed attachment keeps its file, and its uploader becomes the
 * evidence pseudonym.
 */
async function eraseAttachments({ subject, db, storage }: PersonalDataHookContext): Promise<'done'> {
    const { tenantId, userId, pseudonym } = subject
    const pending = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('attachments')
            .select(['id', 'storage_key'])
            .where('tenant_id', '=', tenantId)
            .where('uploaded_by_user_id', '=', userId)
            .where('status', '=', 'pending')
            .execute(),
    )
    if (pending.length > 0) {
        if (storage) await storage.delete(pending.map((row) => row.storage_key))
        await db.withTenant(tenantId, (trx) =>
            trx
                .deleteFrom('attachments')
                .where('tenant_id', '=', tenantId)
                .where(
                    'id',
                    'in',
                    pending.map((row) => row.id),
                )
                .where('status', '=', 'pending')
                .execute(),
        )
    }
    await db.withTenant(tenantId, (trx) =>
        trx
            .updateTable('attachments')
            .set({ uploaded_by_user_id: pseudonym })
            .where('tenant_id', '=', tenantId)
            .where('uploaded_by_user_id', '=', userId)
            .execute(),
    )
    return 'done'
}
