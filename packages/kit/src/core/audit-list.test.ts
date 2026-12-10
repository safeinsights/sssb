import { describe, expect, it } from 'vitest'
import { FRAMEWORK_AUDIT_ACTIONS, PERSONAL_COPY_AUDIT_ACTIONS, auditActorsOf } from './audit'
import {
    type AuditListRow,
    FRAMEWORK_AUDIT_GROUPS,
    auditActorWire,
    auditGroupLabelKey,
    auditGroupsOf,
    auditHookRows,
    auditListQueryString,
    auditRowExtra,
    auditVerbGroupProblems,
    filterAuditRowsInMemory,
    parseAuditListQuery,
    toAuditListItems,
} from './audit-list'

// The pure half of a team's audit list (safeinsights/sssb#473). Its labels, through next-intl, are
// ../i18n/audit-list.test.ts's; its query in SQL is ../db/audit-list-proofs.ts's.

const PSEUDONYM = 'erased:00000000-0000-4000-8000-000000000099'

describe('the groups', () => {
    it('put every framework verb in exactly one group, but a person’s own copy, which is never listed', () => {
        const grouped = Object.values(FRAMEWORK_AUDIT_GROUPS).flat()
        expect(new Set(grouped).size).toBe(grouped.length)
        const listed = FRAMEWORK_AUDIT_ACTIONS.filter(
            (verb) => !(PERSONAL_COPY_AUDIT_ACTIONS as readonly string[]).includes(verb),
        )
        expect([...grouped].sort()).toEqual([...listed].sort())
    })

    it("put the app's groups first, and take a framework verb an app claims out of SSSB's group", () => {
        const groups = auditGroupsOf({ tickets: ['ticket.created'], people: ['membership.invited'] })
        expect(groups.map((g) => `${g.owner}:${g.id}`)).toEqual([
            'app:tickets',
            'app:people',
            'framework:team',
            'framework:jobs',
            'framework:integrations',
            'framework:personal-data',
        ])
        expect(groups.find((g) => g.id === 'team')?.verbs).not.toContain('membership.invited')
        expect(auditGroupLabelKey(groups[0]!)).toBe('auditGroups.tickets')
        expect(auditGroupLabelKey(groups[2]!)).toBe('auditList.groups.team')
    })

    it('drop a framework group whose verbs the app claimed all of', () => {
        const groups = auditGroupsOf({ work: [...FRAMEWORK_AUDIT_GROUPS.jobs] })
        expect(groups.some((g) => g.id === 'jobs')).toBe(false)
    })

    it('are SSSB’s alone when the app exports none', () => {
        expect(auditGroupsOf(undefined).every((g) => g.owner === 'framework')).toBe(true)
        expect(auditVerbGroupProblems(undefined)).toEqual([])
    })

    it("refuse an app's groups that are malformed, naming each problem", () => {
        expect(auditVerbGroupProblems(['ticket.created'])).toHaveLength(1)
        expect(
            auditVerbGroupProblems({
                Tickets: ['ticket.created'],
                team: ['ticket.updated'],
                empty: [],
                odd: ['not a verb', 42],
                mine: ['personal-data.export-downloaded'],
                twice: ['ticket.created'],
            }),
        ).toEqual([
            'group "Tickets" is not an id (lower-case letters, digits and hyphens, at most 63)',
            'group "team" is one of SSSB\'s own groups',
            'group "empty" lists no verbs',
            'group "odd" lists "not a verb", which is not an audit verb',
            'group "odd" lists 42, which is not an audit verb',
            'group "mine" lists personal-data.export-downloaded, which the list never shows (a person\'s own copy)',
            'ticket.created is in both group "Tickets" and group "twice"',
        ])
        expect(() => auditGroupsOf({ team: ['ticket.created'] })).toThrow(/one of SSSB's own groups/)
    })
})

describe('the query a page holds in its URL', () => {
    it('reads every field, ignores the rest, and writes it back the same', () => {
        const params = new URLSearchParams('q=%20Ada%20&from=2026-12-01&to=2026-12-06&group=team&actor=user_ada&page=2')
        const parsed = parseAuditListQuery(params)
        expect(parsed).toEqual({
            kind: 'query',
            query: { group: 'team', actor: 'user_ada', from: '2026-12-01', to: '2026-12-06', q: 'Ada' },
        })
        if (parsed.kind !== 'query') throw new Error('unreachable')
        expect(auditListQueryString(parsed.query)).toBe('group=team&actor=user_ada&from=2026-12-01&to=2026-12-06&q=Ada')
        expect(parseAuditListQuery(new URLSearchParams(auditListQueryString(parsed.query)))).toEqual(parsed)
    })

    it('takes a page’s searchParams record, and reads an empty value as an absent one', () => {
        expect(parseAuditListQuery({ group: '', q: '   ', from: '2026-12-01' })).toEqual({
            kind: 'query',
            query: { from: '2026-12-01' },
        })
        expect(auditListQueryString({})).toBe('')
    })

    it.each([
        ['group', 'group=Team'],
        ['group', 'group=a/b'],
        ['group', 'group=team&group=jobs'],
        ['actor', `actor=${encodeURIComponent(PSEUDONYM)}`],
        ['actor', 'actor=system%3Ascheduler'],
        ['actor', `actor=${'x'.repeat(257)}`],
        ['from', 'from=2026-02-30'],
        ['from', 'from=1969-12-31'],
        ['to', 'to=9999-01-01'],
        ['to', 'to=2026-12-6'],
        ['to', 'from=2026-12-07&to=2026-12-06'],
        ['q', 'q=a'],
        ['q', `q=${'x'.repeat(101)}`],
        ['q', 'q=ad%00a'],
    ])('refuses a malformed %s (%s)', (field, search) => {
        expect(parseAuditListQuery(new URLSearchParams(search))).toEqual({ kind: 'invalid', field })
    })

    it('counts a search term in code points, not UTF-16 units', () => {
        expect(parseAuditListQuery({ q: '🙂🙂' }).kind).toBe('query')
        expect(parseAuditListQuery({ q: '🙂'.repeat(100) }).kind).toBe('query')
    })
})

const row = (overrides: Partial<AuditListRow>): AuditListRow => ({
    id: 'row-1',
    at: '2026-12-10T09:00:00.000000Z',
    orgId: 'org-a',
    actorUserId: 'user_ada',
    action: 'ticket.created',
    subjectType: 'Ticket',
    subjectId: 'ticket-1',
    detail: null,
    ...overrides,
})

describe('what reaches a browser', () => {
    it('never carries an actor’s id, or an erased person’s pseudonym', () => {
        const actors = auditActorsOf('org-a', [
            { id: 'user_ada', name: 'Ada', email: 'ada@example.test', status: 'active' },
        ])
        const items = toAuditListItems(
            [
                row({ id: 'a', actorUserId: 'user_ada' }),
                row({ id: 'b', actorUserId: 'user_gone' }),
                row({ id: 'c', actorUserId: PSEUDONYM }),
                row({ id: 'd', actorUserId: 'service-key:key-9' }),
                row({
                    id: 'e',
                    actorUserId: 'system:scheduler',
                    action: 'schedule.fired',
                    detail: { jobKind: 'digest' },
                }),
            ],
            actors,
        )
        expect(items.map((item) => item.actor)).toEqual([
            { kind: 'person', label: 'Ada' },
            { kind: 'person', label: null },
            { kind: 'erased' },
            { kind: 'machine' },
            { kind: 'system', name: 'scheduler' },
        ])
        const wire = JSON.stringify(items)
        for (const id of ['user_ada', 'user_gone', PSEUDONYM, 'key-9']) expect(wire).not.toContain(id)
        expect(items[4]!.which).toBe('digest')
        expect(auditActorWire({ kind: 'erased', pseudonym: PSEUDONYM })).toEqual({ kind: 'erased' })
    })

    it('adds a hook’s answer to its own row only', () => {
        const items = toAuditListItems(
            [row({ id: 'a' }), row({ id: 'b' })],
            null,
            new Map([['a', { detail: 'to Bo' }]]),
        )
        expect(items[0]!.detail).toBe('to Bo')
        expect(items[1]!.detail).toBeUndefined()
    })
})

describe('what a detail hook sees and gives', () => {
    it('withholds a row whose subject or detail holds an erasure token, at any depth', () => {
        const rows = [
            row({ id: 'kept' }),
            row({ id: 'subject', subjectId: PSEUDONYM }),
            row({ id: 'detail', detail: { to: { who: [PSEUDONYM] } } }),
        ]
        expect(auditHookRows(rows).map((r) => r.id)).toEqual(['kept'])
    })

    it('keeps a string detail, cut to 120 code points, and a path on this origin, and drops the rest', () => {
        expect(auditRowExtra({ detail: 'to Bo', href: '/en/tickets/1' })).toEqual({
            detail: 'to Bo',
            href: '/en/tickets/1',
        })
        expect(auditRowExtra({ detail: 'x'.repeat(200) }).detail).toHaveLength(120)
        for (const href of ['javascript:alert(1)', '//evil.example/x', 'https://evil.example/', '/\\evil.example', 42])
            expect(auditRowExtra({ href })).toEqual({})
        expect(auditRowExtra({ detail: 42 })).toEqual({})
        expect(auditRowExtra({ detail: '  ' })).toEqual({})
        expect(auditRowExtra(null)).toEqual({})
        expect(auditRowExtra({ detail: `by ${PSEUDONYM}`, href: `/people/${PSEUDONYM}` })).toEqual({})
    })
})

describe('filterAuditRowsInMemory', () => {
    const rows = [
        row({ id: 'r1', at: '2026-12-01T10:00:00Z', actorUserId: 'user_ada', action: 'ticket.created' }),
        row({
            id: 'r2',
            at: '2026-12-02T10:00:00Z',
            actorUserId: 'user_bo',
            action: 'ticket.updated',
            subjectId: 't-2',
        }),
        row({
            id: 'r3',
            at: '2026-12-02T10:00:00Z',
            actorUserId: 'user_bo',
            action: 'job.submitted',
            subjectType: 'Job',
        }),
        row({ id: 'other', orgId: 'org-b', at: '2026-12-03T10:00:00Z' }),
        row({ id: 'copy', action: 'personal-data.export-downloaded', at: '2026-12-03T10:00:00Z' }),
    ]
    const ids = (filter: Parameters<typeof filterAuditRowsInMemory>[2]) =>
        filterAuditRowsInMemory(rows, { orgId: 'org-a' }, filter).map((r) => r.id)

    it("lists the org's rows newest first, the id breaking a tie, and never a person's own copy", () => {
        expect(ids({})).toEqual(['r3', 'r2', 'r1'])
    })

    it('holds the server’s meaning of each filter', () => {
        expect(ids({ verbs: ['ticket.created'] })).toEqual(['r1'])
        expect(ids({ verbs: [] })).toEqual([])
        expect(ids({ actorIds: ['user_bo'] })).toEqual(['r3', 'r2'])
        expect(ids({ from: '2026-12-02T10:00:00Z' })).toEqual(['r3', 'r2'])
        expect(ids({ to: '2026-12-02T10:00:00Z' })).toEqual(['r1'])
        expect(ids({ search: { verbs: ['job.submitted'], subjects: [{ type: 'Ticket', id: 't-2' }] } })).toEqual([
            'r3',
            'r2',
        ])
        expect(ids({ search: { subjects: [{ type: 'Job', id: 't-2' }] } })).toEqual([])
        expect(ids({ search: {} })).toEqual([])
        expect(ids({ verbs: ['personal-data.export-downloaded'] })).toEqual([])
    })
})
