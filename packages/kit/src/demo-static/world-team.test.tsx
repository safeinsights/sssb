import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { go } from './hash-route'
import { useDemoWorld } from './world'

/**
 * The static demo's team-management twins (safeinsights/sssb#123) refuse what the server's team handlers refuse: a rank
 * the actor may not act on, oneself, the last admin. In the fixture's `depot`, `fixture-lead` is the admin,
 * `fixture-hand` staff and `fixture-crew` a member.
 */

type World = ReturnType<typeof useDemoWorld>

/** Mounts the world hook and returns a ref that always holds its latest render. */
async function renderWorld(): Promise<{ current: World }> {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const result = {} as { current: World }
    function Probe() {
        result.current = useDemoWorld()
        return null
    }
    // React only flushes `act` updates in an environment that declares itself a test environment.
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const root = createRoot(document.createElement('div'))
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <Probe />
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    return result
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

async function attempt(run: () => Promise<void>): Promise<unknown> {
    let rejection: unknown
    await act(async () => {
        await run().catch((error: unknown) => (rejection = error))
    })
    return rejection
}

/** Runs `step`, then lets the `hashchange` a navigation fires reach the world before anything is read. */
async function settle(step: () => void): Promise<void> {
    await act(async () => {
        step()
        await new Promise((resolve) => setTimeout(resolve, 0))
    })
}

const depotRole = (world: { current: World }, personId: string) =>
    world.current.allPeople.find((p) => p.id === personId)?.memberships.find((m) => m.orgSlug === 'depot')?.role

describe('demo team management', () => {
    it("an admin changes a member's role and removes them, each audited", async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        await act(() => world.current.changeMemberRole('fixture-crew', 'guest'))
        expect(depotRole(world, 'fixture-crew')).toBe('guest')
        await act(() => world.current.removeMember('fixture-hand'))
        expect(depotRole(world, 'fixture-hand')).toBeUndefined()
        expect(world.current.allPeople.some((p) => p.id === 'fixture-hand')).toBe(true)
        expect(world.current.auditEntries.map((e) => e.action)).toEqual(
            expect.arrayContaining(['membership.role-changed', 'membership.removed']),
        )
    })

    it('staff acts on no admin and grants no admin; nobody acts on themselves', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-hand'))
        expect(await attempt(() => world.current.changeMemberRole('fixture-lead', 'member'))).toBeInstanceOf(Error)
        expect(await attempt(() => world.current.changeMemberRole('fixture-crew', 'admin'))).toBeInstanceOf(Error)
        expect(await attempt(() => world.current.removeMember('fixture-hand'))).toBeInstanceOf(Error)
        expect(world.current.teamError).not.toBeNull()
        expect(depotRole(world, 'fixture-lead')).toBe('admin')
        expect(depotRole(world, 'fixture-crew')).toBe('member')
    })

    it('with two admins one may demote the other; the one left is refused acting on themselves', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        await act(() => world.current.changeMemberRole('fixture-hand', 'admin'))
        act(() => world.current.signIn('fixture-hand'))
        await act(() => world.current.changeMemberRole('fixture-lead', 'member'))
        expect(depotRole(world, 'fixture-lead')).toBe('member')
        expect(await attempt(() => world.current.removeMember('fixture-hand'))).toBeInstanceOf(Error)
        expect(depotRole(world, 'fixture-hand')).toBe('admin')
    })

    it("a person removed from a team is not returned to it, nor acts there with another team's role", async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-hand'))
        expect(world.current.activeOrgSlug).toBe('depot')
        act(() => world.current.selectPerson('person:fixture-lead'))
        act(() => world.current.setActiveOrgSlug('annex'))
        await act(() => world.current.changeMemberRole('fixture-hand', 'admin'))
        act(() => world.current.setActiveOrgSlug('depot'))
        await act(() => world.current.removeMember('fixture-hand'))
        act(() => world.current.selectPerson('person:fixture-hand'))
        expect(world.current.activeOrgSlug).toBe('annex')
        // Even placed in the team by hand, they hold no role there: nothing of the team's is theirs to change.
        act(() => world.current.setActiveOrgSlug('depot'))
        expect(await attempt(() => world.current.removeMember('fixture-crew'))).toBeInstanceOf(Error)
        expect(await attempt(() => world.current.renameTeam('Taken Over'))).toBeInstanceOf(Error)
        expect(depotRole(world, 'fixture-crew')).toBe('member')
    })

    it('a member removed and invited back is the same person again, never a second one of one address', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        await act(() => world.current.removeMember('fixture-crew'))
        await act(() => world.current.sendInvite({ email: 'cy.rigger@example.test', role: 'guest' }))
        const id = world.current.invites[0]!.id
        // Accepted from the invitation's own route, as the mail link opens it.
        await settle(() => go(`accept-invite/${id}`))
        expect(world.current.route).toBe(`accept-invite/${id}`)
        await settle(() => world.current.acceptInvite(id, 'Someone Else'))
        expect(world.current.allPeople.filter((p) => p.email === 'cy.rigger@example.test').map((p) => p.id)).toEqual([
            'fixture-crew',
        ])
        expect(depotRole(world, 'fixture-crew')).toBe('guest')
        // The signed-in person is the re-joined one, in the team, on the dashboard: never a person of the overlay before.
        expect(world.current.person?.id).toBe('fixture-crew')
        expect(world.current.person?.memberships).toEqual([{ orgSlug: 'depot', role: 'guest' }])
        expect(world.current.activeOrgSlug).toBe('depot')
        expect(world.current.route).toBe('dashboard')
        expect(world.current.roleInOrg(world.current.person!, 'depot')).toBe('guest')
    })

    it('a re-joined added membership has the role its new invitation offers, not one a change left on it', async () => {
        const world = await renderWorld()
        const annexRole = () =>
            world.current.allPeople.find((p) => p.id === 'fixture-crew')?.memberships.find((m) => m.orgSlug === 'annex')
                ?.role
        const inviteCrewAsGuest = async () => {
            act(() => world.current.setActiveOrgSlug('annex'))
            await act(() => world.current.sendInvite({ email: 'cy.rigger@example.test', role: 'guest' }))
            const id = world.current.invites.find((i) => i.orgSlug === 'annex')!.id
            await settle(() => world.current.acceptInvite(id, 'Cy Rigger'))
            act(() => world.current.selectPerson('person:fixture-lead'))
            act(() => world.current.setActiveOrgSlug('annex'))
        }
        act(() => world.current.signIn('fixture-lead'))
        await inviteCrewAsGuest()
        await act(() => world.current.changeMemberRole('fixture-crew', 'admin'))
        expect(annexRole()).toBe('admin')
        await act(() => world.current.removeMember('fixture-crew'))
        await inviteCrewAsGuest()
        expect(annexRole()).toBe('guest')
    })

    it('revokes a pending invitation and renames the team', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        await act(() => world.current.sendInvite({ email: 'to.revoke@example.test', role: 'guest' }))
        const id = world.current.invites[0]!.id
        await act(() => world.current.revokeInvite(id))
        expect(world.current.invites).toHaveLength(0)
        await act(() => world.current.renameTeam('  Harbor Depot North '))
        expect(world.current.orgName('depot')).toBe('Harbor Depot North')
        expect(await attempt(() => world.current.renameTeam('two\nlines'))).toBeInstanceOf(Error)
        expect(world.current.orgName('depot')).toBe('Harbor Depot North')
    })
})
