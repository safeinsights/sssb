import { describe, expect, test } from 'vitest'
import { type AbilityActor, defineAbilitiesFor } from './abilities'
import type { Role } from './roles'

/**
 * The `none` role: a signed-in person with no standing in the org they are placed in. A fixed org source gives it to
 * every user of the deployment's identity provider by default, which on a shared instance means another product's
 * users too, so it must grant nothing a role or a membership would: no org-scoped read or write, framework or app (the fixture's
 * `Docket`, whose rules lean on `sameOrg`), and never the staff org's manage-all.
 */

const ORG_A = 'org-a'
const ORG_B = 'org-b'
const ACTIONS = ['create', 'read', 'update', 'delete', 'manage'] as const

function actor(overrides: { role: Role; [field: string]: unknown }): AbilityActor {
    return {
        credential: { kind: 'session', id: null },
        userId: 'user-1',
        restricted: false,
        activeOrgId: ORG_A,
        manageAll: false,
        ...overrides,
    } as AbilityActor
}

const ORG_SCOPED = [
    { type: 'Job', orgId: ORG_A },
    { type: 'Membership', orgId: ORG_A },
    { type: 'Org', orgId: ORG_A },
    { type: 'WebhookEndpoint', orgId: ORG_A },
    { type: 'Docket', orgId: ORG_A },
] as const

describe('the none role grants nothing a membership would', () => {
    test('no action on any org-scoped subject in the org it is placed in, framework or app', () => {
        for (const restricted of [true, false]) {
            const ability = defineAbilitiesFor(actor({ role: 'none', restricted }))
            for (const subject of ORG_SCOPED) {
                for (const action of ACTIONS) {
                    expect(ability.can(action, subject), `${action} ${subject.type} (restricted ${restricted})`).toBe(
                        false,
                    )
                }
            }
        }
    })

    test('a manage-all it is handed is not wielded', () => {
        const ability = defineAbilitiesFor(actor({ role: 'none', manageAll: true }))
        expect(ability.can('manage', { type: 'Org', orgId: ORG_B })).toBe(false)
        expect(ability.can('read', { type: 'Job', orgId: ORG_A })).toBe(false)
    })

    test('what is its own stays its own: its profile and its notifications', () => {
        const ability = defineAbilitiesFor(actor({ role: 'none' }))
        expect(ability.can('update', { type: 'User', ownerId: 'user-1' })).toBe(true)
        expect(ability.can('read', { type: 'Notification', ownerId: 'user-1' })).toBe(true)
        expect(ability.can('update', { type: 'User', ownerId: 'user-2' })).toBe(false)
    })

    test('the lowest existing role, for contrast, does read in its org: which is why none is a role of its own', () => {
        const ability = defineAbilitiesFor(actor({ role: 'restricted', restricted: true }))
        expect(ability.can('read', { type: 'Job', orgId: ORG_A })).toBe(true)
    })
})

// safeinsights/sssb#332: an active org of '' (the real adapter's memberless account) is no org, whatever the role, so
// `'' === ''` grants nothing, for a person or for a machine.
describe('an empty active org is no org', () => {
    const EMPTY_SCOPED = ORG_SCOPED.map((subject) => ({ ...subject, orgId: '' }))

    test.each(['admin', 'member', 'guest', 'none'] as const)(
        'a person (role %s) acting in org "" may do nothing to a subject of org ""',
        (role) => {
            const ability = defineAbilitiesFor(actor({ role, activeOrgId: '' }))
            for (const subject of EMPTY_SCOPED) {
                for (const action of ACTIONS) {
                    expect(ability.can(action, subject), `${action} ${subject.type}`).toBe(false)
                }
            }
        },
    )

    test('nor to a subject of a real org', () => {
        const ability = defineAbilitiesFor(actor({ role: 'admin', activeOrgId: '' }))
        expect(ability.can('read', { type: 'Job', orgId: ORG_A })).toBe(false)
    })

    test('its own things stay its own', () => {
        const ability = defineAbilitiesFor(actor({ role: 'none', activeOrgId: '' }))
        expect(ability.can('update', { type: 'User', ownerId: 'user-1' })).toBe(true)
        expect(ability.can('read', { type: 'Notification', ownerId: 'user-1' })).toBe(true)
    })

    test('a machine bound to org "" reads no job of org ""', () => {
        const machine = defineAbilitiesFor({
            kind: 'machine',
            credential: { kind: 'service-key', id: 'key-1' },
            principalId: 'service-key:empty',
            activeOrgId: '',
        })
        expect(machine.can('read', { type: 'Job', orgId: '' })).toBe(false)
        // For contrast, the same machine bound to a real org reads that org's jobs.
        const bound = defineAbilitiesFor({
            kind: 'machine',
            credential: { kind: 'service-key', id: 'key-1' },
            principalId: 'service-key:a',
            activeOrgId: ORG_A,
        })
        expect(bound.can('read', { type: 'Job', orgId: ORG_A })).toBe(true)
    })

    test('for contrast, the same person acting in a real org does', () => {
        expect(defineAbilitiesFor(actor({ role: 'member' })).can('read', { type: 'Job', orgId: ORG_A })).toBe(true)
    })
})
