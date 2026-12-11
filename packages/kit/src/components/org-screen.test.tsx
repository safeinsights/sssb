import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { OrgScreen } from './org-screen'

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    document.body.innerHTML = ''
})

const members = [
    { id: 'u1', name: 'Ada Keeper', email: 'ada@x.test', role: 'admin', status: 'active' as const },
    { id: 'u2', name: 'Sam Rivera', email: 'sam@x.test', role: 'member', status: 'active' as const },
    { id: 'u3', name: null, email: 'staff@x.test', role: 'staff', status: 'active' as const },
    { id: 'i1', name: null, email: 'new@x.test', role: 'guest', status: 'invited' as const },
]

type Props = Partial<React.ComponentProps<typeof OrgScreen>>

async function mount(props: Props = {}) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <OrgScreen
                        orgName="Harbor"
                        members={members}
                        roles={['staff', 'member', 'guest']}
                        canManage
                        onInvite={async () => {}}
                        {...props}
                    />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    const byId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
    const click = (id: string) => act(async () => byId(id)!.click())
    return { container, byId, click }
}

const admin = { id: 'u1', role: 'admin' }

describe('OrgScreen team management', () => {
    it('shows no row controls and no rename card without the new props', async () => {
        const { byId, container } = await mount()
        expect(byId('member-remove-sam@x.test')).toBeNull()
        expect(byId('member-role-sam@x.test')).toBeNull()
        expect(byId('invite-revoke-new@x.test')).toBeNull()
        expect(byId('rename-input')).toBeNull()
        expect(container.textContent).not.toContain(enFramework.org.colActions)
    })

    it('gives an admin controls on others rows, and a (you) marker on their own', async () => {
        const { byId, container } = await mount({
            viewer: admin,
            onChangeRole: async () => {},
            onRemove: async () => {},
        })
        expect(byId('member-role-sam@x.test')).not.toBeNull()
        expect(byId('member-remove-sam@x.test')).not.toBeNull()
        expect(byId('member-role-ada@x.test')).toBeNull()
        expect(byId('member-remove-ada@x.test')).toBeNull()
        expect(byId('member-ada@x.test')!.textContent).toContain(enFramework.org.you)
        expect(container.textContent).toContain(enFramework.org.colActions)
    })

    it('keeps a staff viewer off an admin row but on a member row', async () => {
        const { byId } = await mount({
            viewer: { id: 'u3', role: 'staff' },
            onChangeRole: async () => {},
            onRemove: async () => {},
        })
        expect(byId('member-remove-ada@x.test')).toBeNull()
        expect(byId('member-role-ada@x.test')).toBeNull()
        expect(byId('member-remove-sam@x.test')).not.toBeNull()
    })

    it('calls onChangeRole with the id and role', async () => {
        const onChangeRole = vi.fn(async () => {})
        const { byId, click } = await mount({ viewer: admin, onChangeRole })
        await click('member-role-sam@x.test')
        const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
            (o) => o.textContent === 'guest',
        )!
        await act(async () => option.click())
        expect(onChangeRole).toHaveBeenCalledWith('u2', 'guest')
        expect(byId('member-role-sam@x.test')).not.toBeNull()
    })

    it('asks before removing, and Cancel does not call', async () => {
        const onRemove = vi.fn(async () => {})
        const { byId, click } = await mount({ viewer: admin, onRemove })
        await click('member-remove-sam@x.test')
        expect(byId('confirm-action')).not.toBeNull()
        await click('cancel-action')
        expect(onRemove).not.toHaveBeenCalled()
        expect(byId('confirm-action')).toBeNull()
        await click('member-remove-sam@x.test')
        await click('confirm-action')
        expect(onRemove).toHaveBeenCalledWith('u2')
    })

    it('withdraws an invitation after confirmation', async () => {
        const onRevoke = vi.fn(async () => {})
        const { click } = await mount({ viewer: admin, onRevoke })
        await click('invite-revoke-new@x.test')
        await click('confirm-action')
        expect(onRevoke).toHaveBeenCalledWith('i1')
    })

    it('renames the team with the trimmed name and says Saved', async () => {
        const onRename = vi.fn(async () => {})
        const { byId, click } = await mount({ onRename })
        const input = byId('rename-input') as HTMLInputElement
        expect(input.value).toBe('Harbor')
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '  Annex  ')
            input.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await click('rename-submit')
        expect(onRename).toHaveBeenCalledWith('Annex')
        expect(byId('rename-saved')?.textContent).toBe(enFramework.org.renameSaved)
    })

    it('renders memberError and renameError', async () => {
        const { byId } = await mount({
            viewer: admin,
            onRemove: async () => {},
            onRename: async () => {},
            memberError: 'member failed',
            renameError: 'rename failed',
        })
        expect(byId('member-error')?.textContent).toBe('member failed')
        expect(byId('rename-error')?.textContent).toBe('rename failed')
    })
})
