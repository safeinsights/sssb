import type { AppPersonalData } from '@sssb/kit/core/personal-data'
import { docketStampsEraser, docketWatchesEraser } from './db/migrations/1005_docket_stamps'

/**
 * The fixture's PERSONAL-DATA INVENTORY (the seam side of @sssb/kit/core/personal-data, ADR-0016): every table its
 * migrations create, and what erasing a person does to each. Chosen to exercise the most of the framework:
 *
 * - `dockets` is written by `app_user` (it holds UPDATE): the creator's id becomes the unlinked token, the docket stays;
 * - `docket_stamps` and `docket_watches` are append-only, so their migration generated each an eraser
 *   (`createPersonEraser`), and the entries repeat the very specs it wrote: kept under a pseudonym, and deleted;
 * - the policy waits for an operator's approval, holds for three days and tells the person's team admins and the
 *   operators.
 *
 * `lock` takes the person's dockets, newest first, as an app whose own change locks several of them in that order would.
 * The other hooks do nothing of their own (the fixture has no storage or outside tool). They are all here so the request
 * service's calls to them run on every test. A test that needs a hook to block or answer `pending` passes an inventory
 * of its own.
 *
 * It imports types only, beside the migration's specs (which import nothing but Kysely): `@sssb/kit/core/abilities`
 * reads the policy from this module.
 */
export const personalData: AppPersonalData = {
    policy: { selfErase: 'request', holdDays: 3, notifyDuringHold: 'team-admins', selfExport: true },
    tables: [
        {
            table: 'dockets',
            match: { created_by_user_id: 'id' },
            erase: { created_by_user_id: 'unlinked' },
            rows: 'keep',
            export: {
                section: 'dockets',
                columns: ['id', 'org_id', 'label', 'body', 'status', 'due_on', 'created_at'],
            },
        },
        {
            ...docketStampsEraser,
            eraser: 'generated',
            export: { section: 'docketStamps', columns: ['id', 'org_id', 'remark', 'created_at'] },
        },
        {
            ...docketWatchesEraser,
            eraser: 'generated',
            export: { section: 'docketWatches', columns: ['id', 'org_id', 'created_at'] },
        },
    ],
    noPersonalData: [],
    covers: [],
    precheck: () => Promise.resolve({ ok: true }),
    lock: ({ subject, trx }) =>
        trx
            .selectFrom('dockets')
            .select('id')
            .where('tenant_id', '=', subject.tenantId)
            .where('created_by_user_id', '=', subject.userId)
            .orderBy('created_at', 'desc')
            .orderBy('id', 'desc')
            .forNoKeyUpdate()
            .execute(),
    erase: () => Promise.resolve('done'),
}
