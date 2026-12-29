import type { SelectQueryBuilder } from 'kysely'
import type { DbPort } from '../ports/db'
import { exportRow, type FrameworkExportSection } from '../core/personal-data-copy'
import { OPEN_PERSONAL_DATA_REQUEST_STATES, type PersonalDataRequestKind } from './personal-data'
import { type Reading, readEveryRow } from './rows-in-pages'
import type { DB } from './schema'

/**
 * The FRAMEWORK's part of a person's copy of their data (safeinsights/sssb#101, ADR-0016 decision 6): what the
 * framework's own tables hold about them, read as `app_user` inside ONE `withTenant`, each statement filtering
 * `tenant_id` explicitly as well as through the policies. Each table is read whole, in one statement or, where an answer
 * has a limit, in as many as it takes (./rows-in-pages.ts), so the copy is complete however much the person has. No two
 * tables are read at one moment: at READ COMMITTED each statement sees what has been committed by then. Internal: the
 * request service (`@sssb/kit/server-lib/personal-data`) is the only caller.
 *
 * EXPLICIT COLUMNS ONLY, and never a secret: no webhook endpoint's `secret`, no service key, no credential's id, no
 * token. What is left out, and why:
 * - a notification's `payload` and id (its values name other people: who invited them, whose ticket);
 * - an audit event's `detail` (a writer's codes and counts, held to rules a writer can still get wrong, so nothing here
 *   can show it holds no secret), its credential id, and its `subject_id` (often another person's id);
 * - a job's `payload`, `result_key` and `error`, and a schedule's `spec` (the app's own shapes, which may hold anything);
 * - a webhook endpoint's `secret`, and its deliveries (what was sent to the endpoint, not about the person); its URL is
 *   kept without a user and password, a query or a fragment (`endpointUrl`);
 * - an inbound mail's `to_email`, `handler` and `error` (the app's routing, not what the person sent);
 * - a directory row's `provider_org_id` (the team's binding to the identity provider, not about the person);
 * - a personal API token's hash and id (the hash is what a token is checked against; the id is a credential's, which
 *   the audit section leaves out too): each token is listed by its label, team and dates.
 *
 * Each section is keyed by its name in the copy (`sections/<name>.json`), and its rows are plain JSON: an instant is an
 * ISO-8601 string. A row with an `org_id` is filed under that team by the caller.
 */

// The sections and each one's columns are one list, which the static demo's copy reads too (`../core/personal-data-copy.ts`).
export { FRAMEWORK_EXPORT_SECTIONS, type FrameworkExportSection } from '../core/personal-data-copy'

/** One row of a section: plain JSON values. */
export type ExportRow = Record<string, unknown>

/** What the framework's tables hold about the person, and the tenant's teams to file rows under. */
export interface FrameworkExport {
    sections: Record<FrameworkExportSection, ExportRow[]>
    /** The tenant's teams, by id: what a row's `org_id` is filed under. */
    teams: Map<string, { slug: string; name: string }>
}

/** An instant as an ISO-8601 string (pglite and `pg` give a Date; the Data API driver a string). */
const iso = (value: unknown): string | null =>
    value === null || value === undefined ? null : value instanceof Date ? value.toISOString() : String(value)

/**
 * A webhook endpoint's URL as the copy shows it: without a user and password, a query or a fragment, any of which can
 * carry a credential (an incoming hook's token). A URL that does not parse is left out (`null`).
 */
function endpointUrl(value: string): string | null {
    try {
        const url = new URL(value)
        url.username = ''
        url.password = ''
        url.search = ''
        url.hash = ''
        return url.toString()
    } catch {
        return null
    }
}

/**
 * Reads the framework's part of the person's copy in `tenantId`: the notifications sent to them and their notification
 * preferences, the agreements they accepted, the audit events they acted in, the jobs they requested, the schedules and
 * the webhook endpoints they created, the inbound mail sent from one of `emails` (matched ignoring case), what the
 * people directory recorded of them in each team (migration 0028): every row of theirs, whether or not its team's
 * binding still matches, and their personal API tokens (migration 0039), revoked ones included, without their hashes.
 * `reading` is told before each statement, with the table it reads.
 */
export async function readFrameworkExport(
    db: DbPort,
    tenantId: string,
    person: { userId: string; emails: readonly string[] },
    reading: Reading = () => undefined,
): Promise<FrameworkExport> {
    const { userId } = person
    const emails = [...new Set(person.emails.map((address) => address.toLowerCase()))]
    return db.withTenant(tenantId, async (trx) => {
        /** Every row of `query`, a query of `table`'s that selects `columns`, ordered by `orderBy`, then by id. */
        const every = <TB extends keyof DB, O>(
            table: string,
            columns: readonly (keyof O & string)[],
            query: () => SelectQueryBuilder<DB, TB, O>,
            orderBy: readonly string[],
        ) =>
            readEveryRow(
                {
                    name: table,
                    trx,
                    query,
                    columns,
                    key: { column: `${table}.id`, type: 'uuid' },
                    orderBy: orderBy.map((column) => `${table}.${column}`),
                },
                db.maxAnswerBytes,
                reading,
            ) as Promise<O[]>

        const orgs = await every(
            'organizations',
            ['id', 'slug', 'name'],
            () => trx.selectFrom('organizations').select(['id', 'slug', 'name']).where('tenant_id', '=', tenantId),
            ['slug'],
        )
        // Never `payload`: a notice's values name other people (who invited them, whose ticket), and the person has the
        // notice itself. Nor its id, which tells them nothing.
        const notifications = await every(
            'notifications',
            ['org_id', 'kind', 'read_at', 'created_at'],
            () =>
                trx
                    .selectFrom('notifications')
                    .select(['org_id', 'kind', 'read_at', 'created_at'])
                    .where('tenant_id', '=', tenantId)
                    .where('recipient_user_id', '=', userId),
            ['created_at', 'id'],
        )
        const prefs = await every(
            'notification_prefs',
            ['org_id', 'kind', 'channel', 'enabled', 'updated_at'],
            () =>
                trx
                    .selectFrom('notification_prefs')
                    .select(['org_id', 'kind', 'channel', 'enabled', 'updated_at'])
                    .where('tenant_id', '=', tenantId)
                    .where('user_id', '=', userId),
            ['kind', 'channel'],
        )
        const acceptances = await every(
            'agreement_acceptances',
            ['kind', 'title', 'version', 'accepted_at', 'metadata'],
            () =>
                trx
                    .selectFrom('agreement_acceptances')
                    .innerJoin('agreements', 'agreements.id', 'agreement_acceptances.agreement_id')
                    .select([
                        'agreements.kind as kind',
                        'agreements.title as title',
                        'agreement_acceptances.agreement_version as version',
                        'agreement_acceptances.accepted_at as accepted_at',
                        'agreement_acceptances.metadata as metadata',
                    ])
                    .where('agreement_acceptances.tenant_id', '=', tenantId)
                    .where('agreement_acceptances.user_id', '=', userId),
            ['accepted_at', 'id'],
        )
        // Never `subject_id`: the id of what they acted on, often another person (an invitee, a member removed).
        const activity = await every(
            'audit_events',
            ['org_id', 'action', 'subject_type', 'credential_kind', 'at'],
            () =>
                trx
                    .selectFrom('audit_events')
                    .select(['org_id', 'action', 'subject_type', 'credential_kind', 'at'])
                    .where('tenant_id', '=', tenantId)
                    .where('actor_user_id', '=', userId),
            ['at', 'id'],
        )
        const jobs = await every(
            'jobs',
            ['id', 'org_id', 'kind', 'status', 'attempt', 'created_at', 'updated_at'],
            () =>
                trx
                    .selectFrom('jobs')
                    .select(['id', 'org_id', 'kind', 'status', 'attempt', 'created_at', 'updated_at'])
                    .where('tenant_id', '=', tenantId)
                    .where('requested_by', '=', userId),
            ['created_at', 'id'],
        )
        const schedules = await every(
            'job_schedules',
            ['id', 'org_id', 'kind', 'enabled', 'next_run_at', 'created_at'],
            () =>
                trx
                    .selectFrom('job_schedules')
                    .select(['id', 'org_id', 'kind', 'enabled', 'next_run_at', 'created_at'])
                    .where('tenant_id', '=', tenantId)
                    .where('created_by', '=', userId),
            ['created_at', 'id'],
        )
        // Never `secret`: the column is not selected.
        const endpoints = await every(
            'webhook_endpoints',
            ['id', 'org_id', 'url', 'event_kinds', 'enabled', 'created_at'],
            () =>
                trx
                    .selectFrom('webhook_endpoints')
                    .select(['id', 'org_id', 'url', 'event_kinds', 'enabled', 'created_at'])
                    .where('tenant_id', '=', tenantId)
                    .where('created_by', '=', userId),
            ['created_at', 'id'],
        )
        const mail =
            emails.length === 0
                ? []
                : await every(
                      'inbound_emails',
                      ['id', 'org_id', 'from_email', 'subject', 'body_text', 'body_html', 'status', 'created_at'],
                      () =>
                          trx
                              .selectFrom('inbound_emails')
                              .select([
                                  'id',
                                  'org_id',
                                  'from_email',
                                  'subject',
                                  'body_text',
                                  'body_html',
                                  'status',
                                  'created_at',
                              ])
                              .where('tenant_id', '=', tenantId)
                              .where((eb) => eb(eb.fn('lower', ['from_email']), 'in', emails)),
                      ['created_at', 'id'],
                  )
        const directory = await every(
            'people_directory',
            ['org_id', 'name', 'email', 'first_seen_at', 'last_seen_at'],
            () =>
                trx
                    .selectFrom('people_directory')
                    .select(['org_id', 'name', 'email', 'first_seen_at', 'last_seen_at'])
                    .where('tenant_id', '=', tenantId)
                    .where('user_id', '=', userId),
            ['first_seen_at', 'id'],
        )
        const tokens = await every(
            'personal_tokens',
            ['org_id', 'label', 'created_at', 'expires_at', 'last_used_at', 'revoked_at', 'revoked_reason'],
            () =>
                trx
                    .selectFrom('personal_tokens')
                    .select([
                        'org_id',
                        'label',
                        'created_at',
                        'expires_at',
                        'last_used_at',
                        'revoked_at',
                        'revoked_reason',
                    ])
                    .where('tenant_id', '=', tenantId)
                    .where('user_id', '=', userId),
            ['created_at', 'id'],
        )
        return {
            teams: new Map(orgs.map((org) => [org.id, { slug: org.slug, name: org.name }])),
            sections: {
                notifications: notifications.map((row) =>
                    exportRow('notifications', {
                        org_id: row.org_id,
                        kind: row.kind,
                        read_at: iso(row.read_at),
                        created_at: iso(row.created_at),
                    }),
                ),
                notificationPreferences: prefs.map((row) =>
                    exportRow('notificationPreferences', {
                        org_id: row.org_id,
                        kind: row.kind,
                        channel: row.channel,
                        enabled: row.enabled,
                        updated_at: iso(row.updated_at),
                    }),
                ),
                agreements: acceptances.map((row) =>
                    exportRow('agreements', {
                        kind: row.kind,
                        title: row.title,
                        version: Number(row.version),
                        accepted_at: iso(row.accepted_at),
                        metadata: row.metadata,
                    }),
                ),
                activity: activity.map((row) =>
                    exportRow('activity', {
                        org_id: row.org_id,
                        action: row.action,
                        subject_type: row.subject_type,
                        credential_kind: row.credential_kind,
                        at: iso(row.at),
                    }),
                ),
                jobs: jobs.map((row) =>
                    exportRow('jobs', {
                        id: row.id,
                        org_id: row.org_id,
                        kind: row.kind,
                        status: row.status,
                        attempt: Number(row.attempt),
                        created_at: iso(row.created_at),
                        updated_at: iso(row.updated_at),
                    }),
                ),
                schedules: schedules.map((row) =>
                    exportRow('schedules', {
                        id: row.id,
                        org_id: row.org_id,
                        kind: row.kind,
                        enabled: row.enabled,
                        next_run_at: iso(row.next_run_at),
                        created_at: iso(row.created_at),
                    }),
                ),
                webhookEndpoints: endpoints.map((row) =>
                    exportRow('webhookEndpoints', {
                        id: row.id,
                        org_id: row.org_id,
                        url: endpointUrl(row.url),
                        event_kinds: [...row.event_kinds],
                        enabled: row.enabled,
                        created_at: iso(row.created_at),
                    }),
                ),
                inboundMail: mail.map((row) =>
                    exportRow('inboundMail', {
                        id: row.id,
                        org_id: row.org_id,
                        from_email: row.from_email,
                        subject: row.subject,
                        body_text: row.body_text,
                        body_html: row.body_html,
                        status: row.status,
                        received_at: iso(row.created_at),
                    }),
                ),
                peopleDirectory: directory.map((row) =>
                    exportRow('peopleDirectory', {
                        org_id: row.org_id,
                        name: row.name,
                        email: row.email,
                        first_seen_at: iso(row.first_seen_at),
                        last_seen_at: iso(row.last_seen_at),
                    }),
                ),
                personalTokens: tokens.map((row) =>
                    exportRow('personalTokens', {
                        org_id: row.org_id,
                        label: row.label,
                        created_at: iso(row.created_at),
                        expires_at: iso(row.expires_at),
                        last_used_at: iso(row.last_used_at),
                        revoked_at: iso(row.revoked_at),
                        revoked_reason: row.revoked_reason,
                    }),
                ),
            },
        }
    })
}

/**
 * An erasure that has begun erasing: `running` or `settling`, which is also how the replay after a backup restore
 * reopens one. An export's run cancels a copy to make, a copy is refused for download, and a done one is expired early
 * only beside such an erasure, so during an erasure's hold the person can still have, and download, the copy they asked
 * for before it (the erasure's own step 2 deletes it when it runs).
 */
export const ERASING_STATES = ['running', 'settling'] as const

/**
 * The person's open request of `kind` in the tenant, if there is one (or one in `states`, when given): what an export
 * checks for an open erasure.
 */
export async function openRequestOf(
    db: DbPort,
    tenantId: string,
    kind: PersonalDataRequestKind,
    subjectUserId: string,
    states: readonly string[] = OPEN_PERSONAL_DATA_REQUEST_STATES,
): Promise<{ id: string; state: string } | null> {
    const row = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('personal_data_requests')
            .select(['id', 'state'])
            .where('tenant_id', '=', tenantId)
            .where('kind', '=', kind)
            .where('subject_user_id', '=', subjectUserId)
            .where('state', 'in', states)
            .executeTakeFirst(),
    )
    return row ?? null
}
