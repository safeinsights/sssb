import { describe, expect, test } from 'vitest'
import {
    canManageOrg,
    grantableRoles,
    isAssignableRole,
    isRestricted,
    isRole,
    mayGrantRole,
    mayManageMemberWithRole,
    ROLES,
} from './roles'

describe('roles', () => {
    test('admin and staff manage orgs; others do not', () => {
        expect(canManageOrg('admin')).toBe(true)
        expect(canManageOrg('staff')).toBe(true)
        expect(canManageOrg('member')).toBe(false)
        expect(canManageOrg('guest')).toBe(false)
        expect(canManageOrg('restricted')).toBe(false)
    })

    test('isRole narrows arbitrary strings', () => {
        for (const role of ROLES) expect(isRole(role)).toBe(true)
        expect(isRole('superuser')).toBe(false)
    })

    test('isAssignableRole is every role but admin — what an invite may grant', () => {
        expect(ROLES.filter(isAssignableRole)).toEqual(['staff', 'member', 'guest', 'restricted'])
        expect(isAssignableRole('superuser')).toBe(false)
    })
})

describe('team management ranks (safeinsights/sssb#123)', () => {
    test('an admin grants every role with standing, admin included; staff the assignable ones; anyone else none', () => {
        expect(grantableRoles('admin')).toEqual(['admin', 'staff', 'member', 'guest', 'restricted'])
        expect(grantableRoles('staff')).toEqual(['staff', 'member', 'guest', 'restricted'])
        for (const role of ['member', 'guest', 'restricted', 'none'] as const) expect(grantableRoles(role)).toEqual([])
    })

    test('nobody grants none, and staff never grants admin', () => {
        for (const role of ROLES) expect(mayGrantRole(role, 'none')).toBe(false)
        expect(mayGrantRole('admin', 'admin')).toBe(true)
        expect(mayGrantRole('staff', 'admin')).toBe(false)
        expect(mayGrantRole('admin', 'superuser')).toBe(false)
    })

    test('an admin may act on anyone, staff on anyone but an admin, nobody else on anyone', () => {
        for (const target of ROLES) {
            expect(mayManageMemberWithRole('admin', target)).toBe(true)
            expect(mayManageMemberWithRole('staff', target)).toBe(target !== 'admin')
            for (const actor of ['member', 'guest', 'restricted', 'none'] as const) {
                expect(mayManageMemberWithRole(actor, target)).toBe(false)
            }
        }
    })
})

describe('isRestricted', () => {
    test('restricted by the flag, or by the restricted role, and otherwise not', () => {
        expect(isRestricted(true, 'member')).toBe(true)
        expect(isRestricted(false, 'restricted')).toBe(true)
        expect(isRestricted(undefined, 'restricted')).toBe(true)
        expect(isRestricted(false, 'admin')).toBe(false)
        expect(isRestricted(undefined, 'member')).toBe(false)
    })
})
