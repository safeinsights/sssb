import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * An app that says it has no operators (`staffOrgSlug: null`, safeinsights/sssb#1373): nobody manages everything, whatever
 * their team is called and whatever a session without a team says, on the server and in the static demo's twins. The
 * fixture's own seam names a team, `steward`, so this file declares `null` in its place; what the declaration itself may be is
 * ../core/operator-org.test.ts's.
 */
const seam = vi.hoisted(() => ({ staffOrgSlug: null as unknown }))
vi.mock('@sssb/app-config/abilities', async (importOriginal) => {
    const original = await importOriginal<typeof import('@sssb/app-config/abilities')>()
    return {
        ...original,
        get staffOrgSlug() {
            return seam.staffOrgSlug
        },
    }
})

import type { SeedPerson } from '@sssb/app-config/seed'
import { fixedOrgProblem } from '../adapters/auth-tenancy'
import { holdRecipients, isOperator } from '../demo-static/personal-data-twin'
import { demoRequiresSecondFactor } from '../demo-static/second-factor-requirement'
import type { AuthUser } from '../ports/auth'
import { ForbiddenError } from '../ports/errors'
import { operatorTeam } from '../testing/conformance/operator-team'
import { abilityActorFromUser, authorize, canInActiveOrg } from './authorize'

const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../test-fixture')

const admin = (orgSlug: unknown): AuthUser => ({
    id: 'fixture-admin',
    name: 'Admin',
    email: 'admin@example.test',
    emailVerified: true,
    role: 'admin',
    locale: 'en',
    tenantSlug: 'harbor',
    orgSlug: orgSlug as string,
    restricted: false,
})

beforeEach(() => {
    seam.staffOrgSlug = null
})

describe('an app with no operators', () => {
    // `steward` is the slug an operator team had; `null` and `undefined` are what an adapter that leaves the field out hands.
    it.each(['steward', 'depot', '', null, undefined])('gives an admin whose team is %j no manage-all', (orgSlug) => {
        const user = admin(orgSlug)
        expect(abilityActorFromUser(user, orgSlug as string).manageAll).toBe(false)
        // Another team's members, and the operators' own subject, which no rule but manage-all grants.
        for (const [action, subject] of [
            ['manage', { type: 'Membership', orgId: 'org-elsewhere' }],
            ['read', { type: 'PersonalDataRequest' }],
            ['update', { type: 'PersonalDataRequest' }],
        ] as const) {
            expect(() => authorize(user, orgSlug as string, action, subject), subject.type).toThrow(ForbiddenError)
        }
        expect(canInActiveOrg(user, 'read', 'PersonalDataRequest')).toBe(false)
    })

    it('still lets an admin manage their own team', () => {
        expect(canInActiveOrg(admin('steward'), 'create', 'Membership')).toBe(true)
    })

    it('has none in the static demo either: no operator, and none told of a hold', () => {
        const person = (id: string, orgSlug: string): SeedPerson => ({
            id,
            name: id,
            email: `${id}@example.test`,
            locale: 'en',
            tenantSlug: 'harbor',
            memberships: [{ orgSlug, role: 'admin' }],
            restricted: false,
        })
        const [lead, subject] = [person('lead', 'steward'), person('gone', 'depot')]
        expect(isOperator({ person: lead, orgSlug: 'steward' })).toBe(false)
        const policy = { selfErase: 'immediate', holdDays: 3, notifyDuringHold: 'operators', selfExport: true } as const
        expect(holdRecipients({ policy, subject, actorId: null, people: [lead, subject] })).toEqual([])
        expect(demoRequiresSecondFactor({ some: {} }, lead, null)).toBe(false)
    })

    it('has no home org that a fixed org source must be kept from', () => {
        const fixed = { kind: 'fixed', homeOrgSlug: 'steward', role: 'restricted' } as const
        expect(fixedOrgProblem(fixed, null)).toBeNull()
    })

    it('passes the operator-team check, which refuses an empty slug', async () => {
        const run = () =>
            Promise.all(Object.values(operatorTeam.tests).map(async (test) => test({ appDir: FIXTURE_DIR })))
        await expect(run()).resolves.toBeDefined()
        seam.staffOrgSlug = 'nowhere'
        await expect(run()).rejects.toThrow(/names no team of the seed/)
        seam.staffOrgSlug = ''
        await expect(run()).rejects.toThrow(/is an empty string, which names no team/)
    })
})
