import { personalData } from '@sssb/app-config/personal-data'
import { strFromU8, unzipSync } from 'fflate'
import { Kysely } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import type { AppPersonalData, PersonalDataPolicy } from '../core/personal-data'
import { family } from '../db/family'
import { migrateRegistryToLatest } from '../db/migrate'
import { migrations } from '../db/migrations'
import { getPersonalDataRequest, newErasureToken, openPersonalDataRequest } from '../db/personal-data'
import { runDuePersonalDataRequests } from '../db/personal-data-drain'
import type { DB } from '../db/schema'
import type { Account, Membership } from '../ports/auth'
import type { DbPort } from '../ports/db'
import type { EmailMessage } from '../ports/email'
import { ForbiddenError, NotFoundError, PreconditionFailedError } from '../ports/errors'
import type { StoragePort } from '../ports/storage'
import {
    downloadExport,
    PERSONAL_DATA_EXPORT_MAX_BYTES,
    PERSONAL_DATA_EXPORT_TTL_MS,
    PERSONAL_DATA_EXPORT_URL_SECONDS,
    PersonalDataExportUnavailableError,
    type PersonalDataActor,
    type PersonalDataDeps,
    requestErasure,
    requestExport,
    runPersonalDataRequest,
} from './personal-data'

// An export (a copy of a person's data, safeinsights/sssb#101) on pglite, against the fixture's inventory (dockets,
// docket_stamps, docket_watches) and catalog, with a recording auth port and an in-memory store. `withTenant` runs as
// `app_user`, so the grants and policies hold as on real Postgres.

// The email channel runs inline, so the email that says a copy is ready can be read; its copy is the key and values.
vi.mock('./defer', () => ({ deferAfterResponse: async (_label: string, fn: () => Promise<void>) => fn() }))
vi.mock('next-intl/server', () => ({
    getTranslations:
        async ({ locale }: { locale: string }) =>
        (key: string, values?: Record<string, string>) =>
            `${locale}:${key}${values ? JSON.stringify(values) : ''}`,
}))

let db: Kysely<DB>
let port: DbPort
let harbor: string
let lakeside: string
const orgs: Record<string, string> = {}

const T0 = new Date('2026-12-01T12:00:00.000Z')
const at = (ms: number) => new Date(T0.getTime() + ms)
const SECRET = 'whsec-never-in-a-copy'

beforeAll(async () => {
    db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    await migrateRegistryToLatest(db, migrations)
    harbor = (
        await db
            .insertInto('tenants')
            .values({ slug: 'harbor', name: 'Harbor' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    for (const [slug, name] of [
        ['depot', 'Depot'],
        ['annex', 'Annex'],
        ['steward', 'Steward'],
    ] as const) {
        const org = await db
            .insertInto('organizations')
            .values({ tenant_id: harbor, slug, name })
            .returning('id')
            .executeTakeFirstOrThrow()
        orgs[slug] = org.id
    }
    lakeside = (
        await db
            .insertInto('tenants')
            .values({ slug: 'lakeside', name: 'Lakeside' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    orgs['wharf'] = (
        await db
            .insertInto('organizations')
            .values({ tenant_id: lakeside, slug: 'wharf', name: 'Wharf' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    port = {
        isolation: family.isolation,
        getDb: () => db,
        withTenant: (tenantId, fn) => family.runWithTenant(db, tenantId, fn),
        ready: () => Promise.resolve(),
        migrateToLatest: () => Promise.resolve(),
    }
})

afterAll(async () => {
    await db.destroy()
})

/** An in-memory store that records what it is asked, and can be told to fail a delete. */
function memoryStorage() {
    const objects = new Map<string, { body: Uint8Array; contentType: string }>()
    const failures = { delete: 0 }
    const signed: { key: string; seconds: number | undefined }[] = []
    const storage = {
        async put(key: string, body: Uint8Array | string, contentType: string) {
            objects.set(key, { body: typeof body === 'string' ? new TextEncoder().encode(body) : body, contentType })
        },
        async get(key: string) {
            return objects.get(key) ?? null
        },
        async getSignedDownloadUrl(key: string, seconds?: number) {
            signed.push({ key, seconds })
            return `https://store.example.test/${key}?expires=${seconds}`
        },
        async delete(keys: readonly string[]) {
            if (failures.delete > 0) {
                failures.delete -= 1
                throw new Error('store unavailable')
            }
            for (const key of keys) objects.delete(key)
        },
        async list(prefix: string) {
            return [...objects.keys()].filter((key) => key.startsWith(prefix)).sort()
        },
        createUploadTarget: () => Promise.reject(new Error('not used')),
        copy: () => Promise.reject(new Error('not used')),
        head: () => Promise.reject(new Error('not used')),
    } satisfies StoragePort
    return { objects, failures, signed, storage }
}

const member = (id: string, role: Membership['role'] = 'member'): Membership => ({
    id,
    name: id,
    email: `${id}@example.test`,
    role,
    status: 'active',
})

/** The auth port the service is handed: the accounts it finds, in harbor only. */
function recordingAuth() {
    const accounts = new Map<string, Account>()
    return {
        accounts,
        auth: {
            async findAccount(tenantSlug: string, lookup: { id: string } | { email: string }) {
                if (tenantSlug !== 'harbor') return null
                if ('id' in lookup) return accounts.get(lookup.id) ?? null
                const email = lookup.email.toLowerCase()
                return [...accounts.values()].find((account) => account.emails.includes(email)) ?? null
            },
            revokeInvites: async () => 0,
            removeFromOrgs: async () => 0,
            deleteAccount: async () => 'deleted' as const,
            listMembers: async (orgSlug: string) =>
                orgSlug === 'steward' ? [member('fixture-steward', 'admin')] : [member('fixture-lead', 'admin')],
        },
    }
}

let auth: ReturnType<typeof recordingAuth>
let store: ReturnType<typeof memoryStorage>
let sent: EmailMessage[]
let counter = 0

beforeEach(() => {
    auth = recordingAuth()
    store = memoryStorage()
    sent = []
})

const OPERATOR: PersonalDataActor = { userId: 'fixture-steward', credential: { kind: 'session', id: null } }
const self = (userId: string): PersonalDataActor => ({ userId, credential: { kind: 'session', id: null } })

const withPolicy = (policy: Partial<PersonalDataPolicy>, extra: Partial<AppPersonalData> = {}): AppPersonalData => ({
    ...personalData,
    ...extra,
    policy: { ...personalData.policy, ...policy },
})

function deps(
    overrides: Partial<PersonalDataDeps> & { locale?: 'en' | 'es' } = {},
): PersonalDataDeps & { locale?: 'en' | 'es' } {
    const { locale = 'es', ...rest } = overrides
    return {
        db: port,
        auth: auth.auth,
        storage: store.storage,
        inventory: personalData,
        notify: {
            db: port,
            email: {
                send: async (message: EmailMessage) => {
                    sent.push(message)
                },
            },
            sms: async () => undefined,
            resolveLocale: () => locale,
        },
        publicOrigin: () => 'https://app.example.test',
        ...rest,
    }
}

/** A fresh person of harbor with two addresses. */
function newPerson(): string {
    counter += 1
    const id = `fixture-export-${counter}`
    auth.accounts.set(id, {
        id,
        name: `Person ${counter}`,
        emails: [`e${counter}@example.test`, `E${counter}b@Example.test`],
    })
    return id
}

const ask = (subjectUserId: string, by: 'self' | 'operator' = 'self', d: PersonalDataDeps = deps(), now = T0) =>
    requestExport(d, {
        tenantId: harbor,
        orgId: orgs['depot']!,
        actor: by === 'self' ? self(subjectUserId) : OPERATOR,
        by,
        subjectUserId,
        now,
    })

async function auditRows(requestId: string) {
    return db
        .selectFrom('audit_events')
        .select(['action', 'actor_user_id', 'org_id', 'detail'])
        .where('subject_type', '=', 'PersonalDataRequest')
        .where('subject_id', '=', requestId)
        .orderBy('at', 'asc')
        .orderBy('id', 'asc')
        .execute()
}

/** An erasure of the person, open: what an export must not run beside. */
async function openErasure(subjectUserId: string) {
    await openPersonalDataRequest(port, harbor, {
        kind: 'erase',
        subjectUserId,
        subjectEmails: [],
        requestedBy: 'fixture-steward',
        state: 'held',
        pseudonym: newErasureToken(),
        unlinked: newErasureToken(),
    })
}

const unzip = (body: Uint8Array) =>
    Object.fromEntries(Object.entries(unzipSync(body)).map(([path, bytes]) => [path, strFromU8(bytes)]))

describe('requestExport', () => {
    it("opens the person's own export, due at once, with no replacements, and records it as them", async () => {
        const person = newPerson()
        const { request, created } = await ask(person)
        expect(created).toBe(true)
        expect(request).toMatchObject({
            kind: 'export',
            state: 'requested',
            subjectUserId: person,
            subjectEmails: [`e${counter}@example.test`, `e${counter}b@example.test`],
            requestedBy: person,
            pseudonym: null,
            unlinked: null,
            nextRunAt: T0.toISOString(),
        })
        expect(await auditRows(request.id)).toEqual([
            {
                action: 'personal-data.export-requested',
                actor_user_id: person,
                org_id: orgs['depot'],
                detail: { by: 'self' },
            },
        ])
    })

    it('converges on the open export: a second ask, and an operator asking for it, get the first back', async () => {
        const person = newPerson()
        const first = await ask(person)
        const again = await ask(person)
        const operator = await ask(person, 'operator')
        expect(again).toEqual({ request: first.request, created: false })
        expect(operator).toEqual({ request: first.request, created: false })
        expect(await auditRows(first.request.id)).toHaveLength(1)
    })

    it('lets an operator ask for a copy for a person, whatever selfExport says', async () => {
        const person = newPerson()
        const { request, created } = await ask(
            person,
            'operator',
            deps({ inventory: withPolicy({ selfExport: false }) }),
        )
        expect(created).toBe(true)
        expect(request.requestedBy).toBe('fixture-steward')
        expect((await auditRows(request.id))[0]).toMatchObject({
            actor_user_id: 'fixture-steward',
            detail: { by: 'operator' },
        })
    })

    it("refuses a person's own ask under selfExport: false, and an ask for someone else as `self`", async () => {
        const person = newPerson()
        await expect(ask(person, 'self', deps({ inventory: withPolicy({ selfExport: false }) }))).rejects.toThrow(
            ForbiddenError,
        )
        await expect(
            requestExport(deps(), {
                tenantId: harbor,
                orgId: orgs['depot']!,
                actor: self('fixture-other'),
                by: 'self',
                subjectUserId: person,
            }),
        ).rejects.toThrow(ForbiddenError)
    })

    it('refuses an org of another tenant, and a person the auth port does not find', async () => {
        const person = newPerson()
        await expect(
            requestExport(deps(), {
                tenantId: harbor,
                orgId: orgs['wharf']!,
                actor: self(person),
                by: 'self',
                subjectUserId: person,
            }),
        ).rejects.toThrow(ForbiddenError)
        await expect(ask('fixture-nobody')).rejects.toThrow(NotFoundError)
    })

    it('refuses while an erasure of the person is open, and opens nothing (gate probe: red without the check)', async () => {
        const person = newPerson()
        await openErasure(person)
        await expect(ask(person)).rejects.toThrow(PreconditionFailedError)
        const exports = await db
            .selectFrom('personal_data_requests')
            .select('id')
            .where('subject_user_id', '=', person)
            .where('kind', '=', 'export')
            .execute()
        expect(exports).toEqual([])
    })

    it('refuses with PersonalDataExportUnavailableError when the app stores no files, before anything is written', async () => {
        const person = newPerson()
        const refused = ask(person, 'self', deps({ storage: null }))
        await expect(refused).rejects.toThrow(PersonalDataExportUnavailableError)
        await expect(refused).rejects.toMatchObject({ name: 'PersonalDataExportUnavailableError' })
        const exports = await db
            .selectFrom('personal_data_requests')
            .select('id')
            .where('subject_user_id', '=', person)
            .execute()
        expect(exports).toEqual([])
    })
})

/** The person's rows across the framework's tables and the fixture's, in two teams, beside another person's. */
async function seedRows(person: string, email: string) {
    const depot = orgs['depot']!
    const annex = orgs['annex']!
    await db
        .insertInto('dockets')
        .values([
            { tenant_id: harbor, org_id: depot, label: 'mine in depot', body: 'b1', created_by_user_id: person },
            { tenant_id: harbor, org_id: annex, label: 'mine in annex', body: 'b2', created_by_user_id: person },
            { tenant_id: harbor, org_id: depot, label: 'not mine', body: 'b3', created_by_user_id: 'fixture-other' },
        ])
        .execute()
    // Matched by address alone: another person stamped it, on the person's address.
    await db
        .insertInto('docket_stamps')
        .values({
            tenant_id: harbor,
            org_id: depot,
            stamped_by: 'fixture-other',
            stamper_email: email.toUpperCase(),
            remark: 'stamped',
        })
        .execute()
    await db
        .insertInto('notifications')
        .values({
            tenant_id: harbor,
            org_id: depot,
            recipient_user_id: person,
            kind: 'org.invited',
            payload: { org: 'Depot' },
        })
        .execute()
    await db
        .insertInto('notification_prefs')
        .values({
            tenant_id: harbor,
            org_id: depot,
            user_id: person,
            kind: 'job.completed',
            channel: 'email',
            enabled: false,
        })
        .execute()
    const agreement = await db
        .insertInto('agreements')
        .values({ tenant_id: harbor, kind: 'terms', title: 'Terms', body_md: '# Terms', gating: 'required' })
        .returning('id')
        .executeTakeFirstOrThrow()
    await db
        .insertInto('agreement_acceptances')
        .values({
            tenant_id: harbor,
            agreement_id: agreement.id,
            agreement_version: 1,
            user_id: person,
            metadata: { userAgent: 'ua' },
        })
        .execute()
    await db
        .insertInto('audit_events')
        .values({
            tenant_id: harbor,
            org_id: annex,
            actor_user_id: person,
            action: 'job.submitted',
            subject_type: 'Job',
            detail: { note: 'kept out' },
        })
        .execute()
    await db
        .insertInto('jobs')
        .values({
            tenant_id: harbor,
            org_id: depot,
            kind: 'fixture-run',
            payload: { hidden: 'payload' },
            requested_by: person,
        })
        .execute()
    await db
        .insertInto('job_schedules')
        .values({
            tenant_id: harbor,
            org_id: depot,
            kind: 'fixture-run',
            spec: { every: 'hour' },
            next_run_at: T0,
            created_by: person,
        })
        .execute()
    await db
        .insertInto('webhook_endpoints')
        .values({
            tenant_id: harbor,
            org_id: depot,
            url: 'https://hooks.example.test/in',
            secret: SECRET,
            event_kinds: ['job.completed'],
            created_by: person,
        })
        .execute()
    await db
        .insertInto('inbound_emails')
        .values({
            tenant_id: harbor,
            org_id: null,
            from_email: email,
            to_email: 'desk@app.example.test',
            subject: 'Hello',
            body_text: 'Mail body',
        })
        .execute()
}

type SectionFile = {
    title: string
    description: string
    teams: { team: { slug: string; name: string }; rows: Record<string, unknown>[] }[]
    rows: Record<string, unknown>[]
}

describe('the export run', () => {
    it("makes the person's copy: account, every section by team, the hook's part, a README in their locale, and tells them", async () => {
        const person = newPerson()
        const email = `e${counter}@example.test`
        await seedRows(person, email)
        const inventory: AppPersonalData = {
            ...personalData,
            export: async ({ subject, pass }) => ({
                sections: {
                    dockets: [{ label: 'from the hook', org_id: orgs['annex'] }],
                    extras: [{ note: `for ${subject.userId}`, pass, pseudonym: subject.pseudonym }],
                },
                files: [{ path: 'notes/a.txt', contentType: 'text/plain', body: new TextEncoder().encode('a file') }],
            }),
        }
        const d = deps({ inventory })
        const { request } = await ask(person, 'self', d)
        expect(await runPersonalDataRequest(port, harbor, request.id, d, T0)).toEqual({ outcome: 'done' })

        const done = await getPersonalDataRequest(port, harbor, request.id)
        const key = `personal-data/${harbor}/${request.id}.zip`
        const expiresAt = at(PERSONAL_DATA_EXPORT_TTL_MS).toISOString()
        expect(done).toMatchObject({
            state: 'done',
            artifactKey: key,
            expiresAt,
            nextRunAt: expiresAt,
            subjectUserId: person,
        })
        expect(store.objects.get(key)?.contentType).toBe('application/zip')

        const files = unzip(store.objects.get(key)!.body)
        expect(Object.keys(files).sort()).toEqual(
            [
                'README.html',
                'account.json',
                'files/notes/a.txt',
                ...[
                    'activity',
                    'agreements',
                    'docketStamps',
                    'docketWatches',
                    'dockets',
                    'extras',
                    'inboundMail',
                    'jobs',
                    'notificationPreferences',
                    'notifications',
                    'schedules',
                    'webhookEndpoints',
                ].map((section) => `sections/${section}.json`),
            ].sort(),
        )
        expect(JSON.parse(files['account.json']!)).toEqual({
            name: `Person ${counter}`,
            emails: [email, `e${counter}b@example.test`],
        })
        expect(files['files/notes/a.txt']).toBe('a file')

        const section = (name: string) => JSON.parse(files[`sections/${name}.json`]!) as SectionFile
        // Grouped by team, the teams in slug order; the hook's rows merged into the inventory's section of that name.
        const dockets = section('dockets')
        expect(dockets.title).toBe('Expedientes')
        expect(dockets.teams.map((group) => group.team)).toEqual([
            { slug: 'annex', name: 'Annex' },
            { slug: 'depot', name: 'Depot' },
        ])
        expect(dockets.teams[0]!.rows.map((row) => row['label']).sort()).toEqual(['from the hook', 'mine in annex'])
        expect(dockets.teams[1]!.rows.map((row) => row['label'])).toEqual(['mine in depot'])
        expect(Object.keys(dockets.teams[1]!.rows[0]!).sort()).toEqual(
            ['body', 'created_at', 'due_on', 'id', 'label', 'org_id', 'status'].sort(),
        )
        expect(dockets.rows).toEqual([])
        expect(section('docketStamps').teams[0]!.rows[0]).toMatchObject({ remark: 'stamped' })
        expect(section('extras')).toMatchObject({
            title: 'extras',
            rows: [{ note: `for ${person}`, pass: 'first', pseudonym: '' }],
        })
        // A row with no team (an acceptance, mail with no org) is in `rows`; framework labels come from the kit catalog.
        expect(section('agreements')).toMatchObject({
            title: 'Acuerdos',
            teams: [],
            rows: [{ kind: 'terms', title: 'Terms', version: 1, metadata: { userAgent: 'ua' } }],
        })
        expect(section('inboundMail').rows).toMatchObject([
            { subject: 'Hello', body_text: 'Mail body', from_email: email },
        ])
        expect(section('activity').teams[0]).toMatchObject({
            team: { slug: 'annex' },
            rows: [{ action: 'job.submitted' }],
        })
        expect(section('activity').teams[0]!.rows[0]).not.toHaveProperty('detail')
        expect(section('jobs').teams[0]!.rows[0]).not.toHaveProperty('payload')
        expect(section('webhookEndpoints').teams[0]!.rows[0]).toMatchObject({ url: 'https://hooks.example.test/in' })
        expect(section('webhookEndpoints').teams[0]!.rows[0]).not.toHaveProperty('secret')
        expect(typeof section('notifications').teams[0]!.rows[0]!['created_at']).toBe('string')

        // In the person's locale, escaped, naming every section; nothing anywhere names the product or holds a secret.
        expect(files['README.html']).toContain('<html lang="es">')
        expect(files['README.html']).toContain('Una copia de tus datos')
        expect(files['README.html']).toContain(
            '<code>sections/inboundMail.json</code>: <strong>Correo que enviaste</strong>',
        )
        for (const [path, text] of Object.entries(files)) {
            expect(text.toLowerCase(), path).not.toContain('sssb')
            expect(text, path).not.toContain(SECRET)
            expect(text, path).not.toContain('kept out')
            expect(text, path).not.toContain('not mine')
        }

        expect((await auditRows(request.id)).map((row) => [row.action, row.actor_user_id])).toEqual([
            ['personal-data.export-requested', person],
            ['personal-data.exported', person],
        ])
        // Told in-app and by email, which links to their page, never to the copy.
        const notices = await db
            .selectFrom('notifications')
            .select(['recipient_user_id', 'org_id', 'payload'])
            .where('kind', '=', 'personal-data.export-ready')
            .where('recipient_user_id', '=', person)
            .execute()
        expect(notices).toEqual([
            {
                recipient_user_id: person,
                org_id: orgs['depot'],
                payload: { requestId: request.id, expiresAt: '2026-12-08' },
            },
        ])
        expect(sent).toHaveLength(1)
        expect(sent[0]!.to).toBe(email)
        expect(sent[0]!.html).toContain('https://app.example.test/es/profile')
        expect(sent[0]!.html).toContain('es:notifications.actionPersonalDataExportReady')
        expect(sent[0]!.html).not.toContain('store.example.test')
    })

    it('labels the copy in the default locale when no locale is known for the person', async () => {
        const person = newPerson()
        const d = deps({ notify: null })
        const { request } = await ask(person, 'self', d)
        await runPersonalDataRequest(port, harbor, request.id, d, T0)
        const files = unzip(store.objects.get(`personal-data/${harbor}/${request.id}.zip`)!.body)
        expect(files['README.html']).toContain('<html lang="en">')
        expect(JSON.parse(files['sections/dockets.json']!).title).toBe('Dockets')
    })

    it('blocks a copy past the size bound: nothing stored, nobody told, never retried; asking again re-arms it', async () => {
        const person = newPerson()
        // The default is 25 MiB of zip; a test's bound is tiny, so even an empty copy is past it.
        expect(PERSONAL_DATA_EXPORT_MAX_BYTES).toBe(25 * 1024 * 1024)
        const d = deps({ exportMaxBytes: 200 })
        const { request } = await ask(person, 'self', d)
        expect(await runPersonalDataRequest(port, harbor, request.id, d, T0)).toEqual({
            outcome: 'blocked',
            reason: 'export.too-large',
        })
        const blocked = await getPersonalDataRequest(port, harbor, request.id)
        expect(blocked).toMatchObject({
            state: 'blocked',
            lastError: 'export.too-large',
            nextRunAt: null,
            artifactKey: null,
        })
        expect(store.objects.size).toBe(0)
        expect(sent).toEqual([])
        // Not due again, however late.
        expect(await runPersonalDataRequest(port, harbor, request.id, d, at(30 * 86_400_000))).toMatchObject({
            outcome: 'skipped',
        })

        const again = await ask(person, 'self', deps(), at(60_000))
        expect(again.created).toBe(false)
        expect(again.request).toMatchObject({
            id: request.id,
            state: 'requested',
            attempts: 0,
            lastError: null,
            nextRunAt: at(60_000).toISOString(),
        })
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), at(60_000))).toEqual({ outcome: 'done' })
    })

    it('cancels an export when an erasure of the person opened before its run (gate probe: red without the check)', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        await openErasure(person)
        // Nothing of the person's is read: the hook is never asked.
        const hook = vi.fn(async () => ({}))
        const d = deps({ inventory: { ...personalData, export: hook } })
        expect(await runPersonalDataRequest(port, harbor, request.id, d, T0)).toEqual({
            outcome: 'cancelled',
            reason: 'erasure',
        })
        expect(hook).not.toHaveBeenCalled()
        expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
            state: 'cancelled',
            artifactKey: null,
            nextRunAt: null,
        })
        expect(store.objects.size).toBe(0)
        expect((await auditRows(request.id)).at(-1)).toMatchObject({
            action: 'personal-data.export-cancelled',
            detail: { reason: 'erasure' },
        })
    })

    it('cancels, and deletes the copy it stored, when an erasure opened during the build', async () => {
        const person = newPerson()
        const inventory: AppPersonalData = {
            ...personalData,
            export: async ({ subject }) => {
                await openErasure(subject.userId)
                return {}
            },
        }
        const d = deps({ inventory })
        const { request } = await ask(person, 'self', d)
        expect(await runPersonalDataRequest(port, harbor, request.id, d, T0)).toEqual({
            outcome: 'cancelled',
            reason: 'erasure',
        })
        expect(store.objects.size).toBe(0)
        expect(sent).toEqual([])
    })

    it('cancels an export whose person the auth port no longer finds, and one whose app now stores no files', async () => {
        const gone = newPerson()
        const first = await ask(gone)
        auth.accounts.delete(gone)
        expect(await runPersonalDataRequest(port, harbor, first.request.id, deps(), T0)).toEqual({
            outcome: 'cancelled',
            reason: 'no-account',
        })
        const person = newPerson()
        const second = await ask(person)
        expect(await runPersonalDataRequest(port, harbor, second.request.id, deps({ storage: null }), T0)).toEqual({
            outcome: 'cancelled',
            reason: 'no-storage',
        })
    })

    it('refuses a hook file whose path could leave files/: the run fails, backed off, and nothing is stored', async () => {
        for (const path of ['../escape.txt', '/abs.txt', 'a\\b.txt', 'a/../../b.txt']) {
            const person = newPerson()
            const inventory: AppPersonalData = {
                ...personalData,
                export: async () => ({ files: [{ path, contentType: 'text/plain', body: new Uint8Array([1]) }] }),
            }
            const d = deps({ inventory })
            const { request } = await ask(person, 'self', d)
            expect(await runPersonalDataRequest(port, harbor, request.id, d, T0), path).toEqual({
                outcome: 'failed',
                state: 'running',
                code: 'export.build',
            })
            expect(await getPersonalDataRequest(port, harbor, request.id)).toMatchObject({
                state: 'running',
                attempts: 1,
                lastError: 'export.build',
            })
        }
        expect(store.objects.size).toBe(0)
    })

    it('runs an export once when two runs overlap', async () => {
        const person = newPerson()
        const { request } = await ask(person)
        const outcomes = await Promise.all([
            runPersonalDataRequest(port, harbor, request.id, deps(), T0),
            runPersonalDataRequest(port, harbor, request.id, deps(), T0),
        ])
        expect(outcomes.map((o) => o.outcome).sort()).toEqual(['done', 'skipped'])
        expect((await auditRows(request.id)).filter((row) => row.action === 'personal-data.exported')).toHaveLength(1)
    })
})

/** A done export of a fresh person, made at T0. */
async function doneExport() {
    const person = newPerson()
    const { request } = await ask(person)
    expect(await runPersonalDataRequest(port, harbor, request.id, deps(), T0)).toEqual({ outcome: 'done' })
    return { person, id: request.id, key: `personal-data/${harbor}/${request.id}.zip` }
}

describe('downloadExport', () => {
    it('answers the person a link valid for 5 minutes, and records it as them', async () => {
        const { person, id, key } = await doneExport()
        const { url } = await downloadExport(deps(), {
            tenantId: harbor,
            requestId: id,
            actor: self(person),
            now: at(60_000),
        })
        expect(url).toBe(`https://store.example.test/${key}?expires=300`)
        expect(store.signed).toEqual([{ key, seconds: PERSONAL_DATA_EXPORT_URL_SECONDS }])
        expect((await auditRows(id)).at(-1)).toMatchObject({
            action: 'personal-data.export-downloaded',
            actor_user_id: person,
            org_id: orgs['depot'],
        })
    })

    it('answers everyone else, and every copy that is not ready, with the same NotFoundError (gate probe: red without the subject check)', async () => {
        const { person, id } = await doneExport()
        const pending = (await ask(newPerson())).request
        const refused: [string, Parameters<typeof downloadExport>[1], PersonalDataDeps?][] = [
            ['an operator', { tenantId: harbor, requestId: id, actor: OPERATOR }],
            ['another person', { tenantId: harbor, requestId: id, actor: self('fixture-other') }],
            ['another tenant', { tenantId: lakeside, requestId: id, actor: self(person) }],
            [
                'an expired copy',
                { tenantId: harbor, requestId: id, actor: self(person), now: at(PERSONAL_DATA_EXPORT_TTL_MS) },
            ],
            ['a copy not made yet', { tenantId: harbor, requestId: pending.id, actor: self(pending.subjectUserId!) }],
            [
                'an id that names nothing',
                { tenantId: harbor, requestId: '00000000-0000-4000-8000-000000000000', actor: self(person) },
            ],
            ['an id that is not one', { tenantId: harbor, requestId: 'nope', actor: self(person) }],
            ['storage none', { tenantId: harbor, requestId: id, actor: self(person) }, deps({ storage: null })],
        ]
        const messages = new Set<string>()
        for (const [name, input, d] of refused) {
            const error = await downloadExport(d ?? deps(), { now: at(60_000), ...input }).then(
                () => null,
                (e: unknown) => e,
            )
            expect(error, name).toBeInstanceOf(NotFoundError)
            messages.add((error as Error).message)
        }
        expect([...messages]).toHaveLength(1)
        expect(store.signed).toEqual([])
        expect((await auditRows(id)).map((row) => row.action)).not.toContain('personal-data.export-downloaded')
    })
})

describe('expiry', () => {
    it('deletes the copy once its 7 days are up, expires the export and forgets the person (gate probe: red when skipped)', async () => {
        const { id, key } = await doneExport()
        // Not before its time.
        expect(
            await runPersonalDataRequest(port, harbor, id, deps(), at(PERSONAL_DATA_EXPORT_TTL_MS - 1)),
        ).toMatchObject({ outcome: 'skipped' })
        expect(store.objects.has(key)).toBe(true)
        expect(await runPersonalDataRequest(port, harbor, id, deps(), at(PERSONAL_DATA_EXPORT_TTL_MS))).toEqual({
            outcome: 'expired',
        })
        expect(store.objects.has(key)).toBe(false)
        expect(await getPersonalDataRequest(port, harbor, id)).toMatchObject({
            state: 'expired',
            artifactKey: null,
            nextRunAt: null,
            subjectUserId: null,
            subjectEmails: null,
        })
        expect((await auditRows(id)).at(-1)).toMatchObject({ action: 'personal-data.export-expired' })
    })

    it('keeps a copy whose delete failed done, retried after a backoff; a copy already gone is no error', async () => {
        const { id, key } = await doneExport()
        store.failures.delete = 1
        const late = at(PERSONAL_DATA_EXPORT_TTL_MS)
        expect(await runPersonalDataRequest(port, harbor, id, deps(), late)).toEqual({
            outcome: 'failed',
            state: 'done',
            code: 'export.expire',
        })
        const kept = await getPersonalDataRequest(port, harbor, id)
        expect(kept).toMatchObject({ state: 'done', attempts: 1, lastError: 'export.expire', artifactKey: key })
        expect(Date.parse(kept!.nextRunAt!)).toBeGreaterThan(late.getTime())
        store.objects.delete(key)
        expect(await runPersonalDataRequest(port, harbor, id, deps(), new Date(Date.parse(kept!.nextRunAt!)))).toEqual({
            outcome: 'expired',
        })
    })
})

describe('the drain', () => {
    it('runs a due erasure and a due export in one pass, each by its kind', async () => {
        const erased = newPerson()
        const exported = newPerson()
        const d = deps({ inventory: withPolicy({ holdDays: 0 }) })
        const erasure = await requestErasure(d, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: erased,
            now: T0,
        })
        const { request } = await ask(exported, 'self', d)
        const outcomes = new Map<string, string>()
        const result = await runDuePersonalDataRequests(port, T0, async (tenantId, requestId) => {
            const run = await runPersonalDataRequest(port, tenantId, requestId, d, T0)
            outcomes.set(requestId, run.outcome)
            return run.outcome === 'failed' ? 'failed' : 'ran'
        })
        expect(outcomes.get(erasure.request.id)).toBe('settling')
        expect(outcomes.get(request.id)).toBe('done')
        expect(result.failed).toBe(0)
    })
})
