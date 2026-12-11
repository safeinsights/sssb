import { describe, expect, it } from 'vitest'
import type { AbilitySubject } from '../../core/abilities'
import type { AuthUser } from '../../ports/auth'
import { auditGroupLabelProblems, outsiderAdmissions } from './audit-seam'

// The `audit-seam` check's judgements, on seams of every shape. Its reading of a real app's seam runs in each app's
// own conformance suite; neither SSSB app, nor the fixture, runs a fixed org source, so the loose subjects are here.

describe('the audit-seam check', () => {
    it("passes SSSB's own subject, whatever the org source", () => {
        expect(outsiderAdmissions((user) => ({ type: 'AuditEvent', orgId: user.orgSlug }))).toEqual([])
    })

    it('judges a restricted person an outsider only where the org source makes everyone one', () => {
        // The fixture's Docket admits any member with standing to read, restricted ones included: fine under a
        // provider org source, where restricted is a member's role; the whole identity provider under a fixed one.
        const docket = (user: AuthUser): AbilitySubject => ({ type: 'Docket', orgId: user.orgSlug })
        expect(outsiderAdmissions(docket, ['none'])).toEqual([])
        expect(outsiderAdmissions(docket)).toEqual([
            'a person of role restricted in sssb-conformance-home may read the audit list (Docket)',
        ])
    })

    it("judges outsiders in the app's home org too, where a subject the app anchors there admits them", () => {
        // A subject the app anchors to its home org itself, not to the session: an outsider placed elsewhere is
        // refused, and every person a fixed org source places in that home org is admitted.
        const anchored = (): AbilitySubject => ({ type: 'Docket', orgId: 'main' })
        expect(outsiderAdmissions(anchored, ['restricted'])).toEqual([])
        expect(outsiderAdmissions(anchored, ['restricted'], [{ orgSlug: 'main', role: 'restricted' }])).toEqual([
            'a person of role restricted in main may read the audit list (Docket)',
        ])
    })

    it('judges the home org with the role the source gives, so a staff-org home is no operator', () => {
        // `steward` is the fixture's staff org. A fixed source handing out `none` there places nobody with the
        // operators' power; a restricted person placed there would wield it, and admit every subject.
        const trail = (user: AuthUser): AbilitySubject => ({ type: 'AuditEvent', orgId: user.orgSlug })
        expect(outsiderAdmissions(trail, ['none', 'restricted'], [{ orgSlug: 'steward', role: 'none' }])).toEqual([])
        expect(outsiderAdmissions(trail, [], [{ orgSlug: 'steward', role: 'restricted' }])).toEqual([
            'a person of role restricted in steward may read the audit list (AuditEvent)',
        ])
    })

    it('fails a subject that admits a person of role none or restricted', () => {
        // Notification is self-only: its owner may read it, whoever they are, which is everyone here.
        const loose = (user: AuthUser): AbilitySubject => ({ type: 'Notification', ownerId: user.id })
        expect(outsiderAdmissions(loose)).toEqual([
            'a person of role none in sssb-conformance-home may read the audit list (Notification)',
            'a person of role restricted in sssb-conformance-home may read the audit list (Notification)',
        ])
    })

    it('fails a subject the list refuses to read on', () => {
        const refused = () => {
            throw new Error('names Notification')
        }
        expect(outsiderAdmissions(refused)).toEqual([
            'auditListSubject is refused: names Notification',
            'auditListSubject is refused: names Notification',
        ])
    })

    it('fails a group with no label, or a label that is not plain text, in any locale', () => {
        const groups = { tickets: ['ticket.created'], people: ['membership.invited'] }
        expect(
            auditGroupLabelProblems(groups, {
                en: { auditGroups: { tickets: 'Tickets', people: 'People' } },
                es: { auditGroups: { tickets: 'Tiques {n}' } },
            }),
        ).toEqual([
            'es: auditGroups.tickets is not plain text',
            "es: auditGroups.people is missing (label each group in the app's catalog)",
        ])
        expect(auditGroupLabelProblems(undefined, { en: {} })).toEqual([])
    })
})
