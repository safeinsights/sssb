import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NotificationCopy } from '../core/notifications'
import type { Membership } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { notifyAdmins, notifyMember } from '../server-lib/notify'
import { runFanOut } from './index'
import { makeTestTmpDir } from './tmp-dir'

// SSSB's real fan-out over the simulated database, with nothing mocked but, where a case says so, what an app would have
// got wrong in its notifications seam: no `server-only`, no Next request, no stand-in for the adapter registry.
const seam = vi.hoisted(() => ({ copy: null as null | (() => unknown), html: null as null | (() => string) }))
vi.mock('@sssb/app-config/notifications', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@sssb/app-config/notifications')>()
    return {
        ...actual,
        appNotificationCopy: (...args: Parameters<typeof actual.appNotificationCopy>) =>
            (seam.copy ?? (() => actual.appNotificationCopy(...args)))() as NotificationCopy,
        notificationEmailHtml: (...args: Parameters<typeof actual.notificationEmailHtml>) =>
            (seam.html ?? (() => actual.notificationEmailHtml(...args)))(),
    }
})

const tmp = makeTestTmpDir('app-fan-out-')
let db: DbPort
let scope: { tenantId: string; orgId: string }
beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    db = (await import('../adapters/fake/db')).fakeDb
    await db.ready()
    const org = await db
        .getDb()
        .selectFrom('organizations')
        .select(['id', 'tenant_id'])
        .where('slug', '=', 'depot')
        .executeTakeFirstOrThrow()
    scope = { tenantId: org.tenant_id, orgId: org.id }
}, 60_000)
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})
beforeEach(() => {
    seam.copy = null
    seam.html = null
})

const member = (id: string, role: Membership['role'], email = `${id}@example.test`): Membership => ({
    id,
    email,
    name: `The ${id}`,
    role,
    status: 'active',
})
const LEAD = member('fixture-lead', 'admin')
const HAND = member('fixture-hand', 'member')
const notice = (to: Membership, members: Membership[] = [LEAD, HAND]) => ({
    ...scope,
    members,
    recipientUserId: to.id,
    kind: 'docket.flagged' as const,
    payload: { docketId: 'd-1', label: 'Rope', orgName: 'Depot' },
})

describe('runFanOut', () => {
    it('hands back the notice, the mail and the SMS of a notice, in the catalog a server would read', async () => {
        const { notices, mail, sms } = await runFanOut({ db }, ({ deps }) => notifyMember(deps, notice(HAND)))
        expect(notices).toEqual([
            {
                ...scope,
                recipientUserId: 'fixture-hand',
                kind: 'docket.flagged',
                payload: { docketId: 'd-1', label: 'Rope', orgName: 'Depot' },
            },
        ])
        expect(mail).toEqual([
            {
                to: 'fixture-hand@example.test',
                subject: 'Docket flagged: Rope',
                html: expect.stringContaining('Depot flagged the docket “Rope”.'),
                text: expect.stringContaining('Depot flagged the docket “Rope”.'),
            },
        ])
        expect(sms).toEqual([
            {
                to: 'The fixture-hand',
                body: 'Depot flagged “Rope”.',
                kind: 'docket.flagged',
                recipientUserId: 'fixture-hand',
            },
        ])
    })

    it('hands a job handler its notifier, and says only what this run wrote', async () => {
        await runFanOut({ db }, ({ notify }) => notify.member(notice(HAND)))
        const { notices, mail } = await runFanOut({ db }, ({ notify }) => notify.admins(notice(LEAD)))
        expect(notices.map((row) => row.recipientUserId)).toEqual(['fixture-lead'])
        expect(mail.map((message) => message.to)).toEqual(['fixture-lead@example.test'])
    })

    it('answers the notices in the order the people were told, though their rows share an instant', async () => {
        const staff = member('fixture-staff', 'staff')
        for (let run = 0; run < 20; run += 1) {
            const { notices, mail } = await runFanOut({ db }, ({ notify }) =>
                notify.admins({ ...notice(LEAD), members: [LEAD, staff] }),
            )
            expect(notices.map((row) => row.recipientUserId)).toEqual(['fixture-lead', 'fixture-staff'])
            expect(mail.map((message) => message.to)).toEqual([LEAD.email, staff.email])
        }
    })

    it('writes the mail in the language it is given', async () => {
        const { mail } = await runFanOut({ db, locale: 'es' }, ({ deps }) => notifyMember(deps, notice(HAND)))
        expect(mail[0]!.subject).toBe('Expediente marcado: Rope')
        expect(mail[0]!.html).toContain('lang="es"')
    })

    it('answers nothing, and fails nothing, when the notice was due to nobody', async () => {
        const excluded = { ...notice(HAND), excludeUserId: HAND.id }
        const result = await runFanOut({ db }, ({ deps }) => notifyMember(deps, excluded))
        expect(result).toEqual({ notices: [], mail: [], sms: [] })
    })

    it('respects the preferences the recipient saved', async () => {
        const quiet = member('fixture-quiet', 'member')
        await db.withTenant(scope.tenantId, (trx) =>
            trx
                .insertInto('notification_prefs')
                .values({
                    tenant_id: scope.tenantId,
                    org_id: scope.orgId,
                    user_id: quiet.id,
                    kind: 'docket.flagged',
                    channel: 'email',
                    enabled: false,
                })
                .execute(),
        )
        const { notices, mail } = await runFanOut({ db }, ({ deps }) => notifyMember(deps, notice(quiet, [quiet])))
        expect(notices).toHaveLength(1)
        expect(mail).toEqual([])
    })
})

describe('runFanOut fails where a server would only log', () => {
    /** The failure of a run, as a test's reporter would show it. */
    async function failure(run: Promise<unknown>): Promise<Error> {
        const error = await run.then(
            () => null,
            (thrown: unknown) => thrown,
        )
        expect(error).toBeInstanceOf(Error)
        return error as Error
    }
    const copyWith = (keys: object) => () => ({
        namespace: 'appNotifications',
        titleKey: 'titleDocketFlagged',
        bodyKey: 'bodyDocketFlagged',
        smsKey: 'smsDocketFlagged',
        subjectKey: 'subjectDocketFlagged',
        values: { label: 'Rope', org: 'Depot' },
        ...keys,
    })

    it('names the channel and the cause of a message the catalog lacks, and no channel that worked', async () => {
        seam.copy = copyWith({ subjectKey: 'subjectNobodyWrote' })
        const error = await failure(runFanOut({ db }, ({ deps }) => notifyMember(deps, notice(HAND))))
        expect(error.message).toContain('docket.flagged to fixture-hand, on email: MISSING_MESSAGE')
        expect(error.message).toContain('appNotifications.subjectNobodyWrote')
        expect(error.message).not.toContain('on sms')
        expect((error.cause as Error).message).toContain('MISSING_MESSAGE')
    })

    it('names an argument the copy never passes', async () => {
        seam.copy = copyWith({ values: { label: 'Rope' } })
        const error = await failure(runFanOut({ db }, ({ notify }) => notify.member(notice(HAND))))
        expect(error.message).toMatch(/on email: FORMATTING_ERROR.*\n.*on sms: FORMATTING_ERROR/)
    })

    it('names an address no email adapter would send to', async () => {
        const list = member('fixture-list', 'member', 'a@example.test, b@example.test')
        const error = await failure(runFanOut({ db }, ({ deps }) => notifyMember(deps, notice(list, [list]))))
        expect(error.message).toContain('docket.flagged to fixture-list, on email: email: `to` must be exactly one')
    })

    it("names the app's email template that throws, which a server replaces with SSSB's", async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        seam.html = () => {
            throw new Error('the template broke')
        }
        const error = await failure(runFanOut({ db }, ({ deps }) => notifyMember(deps, notice(HAND))))
        expect(error.message).toContain('docket.flagged to fixture-hand, on email: the template broke')
        warn.mockRestore()
    })

    it("names each recipient whose bell's row could not be written, once each", async () => {
        // The preferences are read, and no row is written.
        const refusing: DbPort = {
            ...db,
            withTenant: (tenantId, fn, work) =>
                work?.readOnly ? db.withTenant(tenantId, fn, work) : Promise.reject(new Error('the table said no')),
        }
        const staff = member('fixture-staff', 'staff')
        const error = await failure(
            runFanOut({ db: refusing }, ({ deps }) => notifyAdmins(deps, { ...notice(LEAD), members: [LEAD, staff] })),
        )
        expect(error.message.match(/on in_app: the table said no/g)).toHaveLength(2)
        expect(error.message).not.toContain('before any channel')
    })

    it('names every recipient, even when one error stopped them all', async () => {
        const shared = new Error('no such payload')
        seam.copy = () => {
            throw shared
        }
        const staff = member('fixture-staff', 'staff')
        const error = await failure(
            runFanOut({ db }, ({ notify }) => notify.admins({ ...notice(LEAD), members: [LEAD, staff] })),
        )
        expect(error.message).toContain('docket.flagged to fixture-lead, before any channel: no such payload')
        expect(error.message).toContain('docket.flagged to fixture-staff, before any channel: no such payload')
    })

    it('names a link the email had to leave out', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const error = await failure(
            runFanOut({ db }, ({ deps }) =>
                notifyMember(deps, {
                    ...notice(HAND),
                    kind: 'personal-data.export-ready',
                    payload: { requestId: 'r-1', expiresAt: '2026-12-19' },
                    actionUrl: '/es/profile',
                }),
            ),
        )
        expect(error.message).toContain('on email: its actionUrl is not an absolute http(s) URL')
        expect(error.message).not.toContain('/es/profile')
        vi.restoreAllMocks()
    })

    it('names what stopped a notice before any channel, first even when the code under test then threw', async () => {
        seam.copy = () => {
            throw new Error('no such payload')
        }
        const error = await failure(
            runFanOut({ db }, async ({ deps }) => {
                expect(await notifyMember(deps, notice(HAND))).toBe(true)
            }),
        )
        expect(error.message).toContain('docket.flagged to fixture-hand, before any channel: no such payload')
        expect(error.message).toContain('and then the code under test threw: expected false to be true')
    })

    it('throws what the code under test threw, as it is, when no channel failed', async () => {
        const own = new Error('the ticket is gone')
        expect(await failure(runFanOut({ db }, () => Promise.reject(own)))).toBe(own)
    })
})
