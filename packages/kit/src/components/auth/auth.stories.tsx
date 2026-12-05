import { Anchor, Group } from '@mantine/core'
import { OrgScreen } from '../org-screen'
import { AccountRefused } from './account-refused'
import { OrgSwitcher } from './org-switcher'
import { PeoplePicker } from './people-picker'
import { PreviewRow } from './preview-row'
import { SecondFactorStep, type SecondFactor } from './second-factor-step'
import { SignInScreen } from './sign-in-screen'
import { UserMenu } from './user-menu'

const people = [
    { id: 'fixture-lead', name: 'Ada Keeper', role: 'admin', tenantName: 'Harbor Works' },
    { id: 'fixture-crew', name: 'Cy Rigger', role: 'member', tenantName: 'Harbor Works' },
]

export const SignIn = () => <SignInScreen body={<PeoplePicker people={people} onPick={() => {}} />} />

const legalLinks = { label: 'Legal', terms: 'Terms', privacy: 'Privacy' }

/** The legal slot filled, as an app fills it: its own content and names. */
export const SignInLegalLinks = () => (
    <SignInScreen
        body={<PeoplePicker people={people} onPick={() => {}} />}
        legal={
            <Group component="nav" aria-label={legalLinks.label} gap="md" justify="center">
                <Anchor href="#" size="sm">
                    {legalLinks.terms}
                </Anchor>
                <Anchor href="#" size="sm">
                    {legalLinks.privacy}
                </Anchor>
            </Group>
        }
    />
)

/** A refusal whose reason the page did not pass: both causes named, with the security page's link and a sign-out. */
export const SignInRefused = () => <SignInScreen body={<AccountRefused onSignOut={() => {}} />} />

/** A person the provider signed in whose account names another site: why, and an explicit sign-out. */
export const SignInRefusedOtherTenant = () => (
    <SignInScreen body={<AccountRefused reason="other-tenant" onSignOut={() => {}} />} />
)

/** A person whose session lacks the second factor the deployment requires: the security page's link. */
export const SignInRefusedSecondFactor = () => (
    <SignInScreen body={<AccountRefused reason="second-factor-required" securityHref="#" onSignOut={() => {}} />} />
)

const secondFactorStep = (factors: readonly [SecondFactor, ...SecondFactor[]], newDevice = false) => (
    <SignInScreen
        body={
            <SecondFactorStep
                factors={factors}
                newDevice={newDevice}
                onSend={async () => true}
                onVerify={async () => false}
                onBack={() => {}}
            />
        }
    />
)

/** The step after the password, for an account with a second factor: every kind offered, each code refused. */
export const SignInSecondFactor = () =>
    secondFactorStep([
        { kind: 'authenticator' },
        { kind: 'phone', destination: '+1*******99' },
        { kind: 'email', destination: 'a***r@example.test' },
        { kind: 'backup' },
    ])

/** The step for a device the provider does not know: a code sent as it opens, and the resend cooldown. */
export const SignInNewDevice = () => secondFactorStep([{ kind: 'email', destination: 'a***r@example.test' }], true)

/** The shared identity row behind the switcher and the user menu — org (squared) and user (round). */
export const IdentityRows = () => (
    <Group p="md" gap="xl">
        <PreviewRow name="Harbor Depot" title="Harbor Depot" subtitle="admin" />
        <PreviewRow name="Ada Keeper" title="Ada Keeper" subtitle="ada.keeper@example.test" rounded />
    </Group>
)

/** Header org switcher — trigger opens a popover of memberships with per-org roles + active check. */
export const OrganizationSwitcher = () => (
    <Group justify="flex-end" p="md">
        <OrgSwitcher
            activeSlug="depot"
            orgs={[
                { slug: 'depot', name: 'Harbor Depot', role: 'admin' },
                { slug: 'annex', name: 'Harbor Annex', role: 'admin' },
            ]}
            onSwitch={() => {}}
        />
    </Group>
)

/** Header user menu — avatar trigger opening a preview-row header + account actions. */
export const AccountMenu = () => (
    <Group justify="flex-end" p="md">
        <UserMenu
            user={{ name: 'Ada Keeper', email: 'ada.keeper@example.test' }}
            onProfile={() => {}}
            onSecurity={() => {}}
            onSignOut={() => {}}
        />
    </Group>
)

export const Organization = () => (
    <OrgScreen
        orgName="Harbor Depot"
        members={[
            { id: '1', name: 'Ada Keeper', email: 'ada.keeper@example.test', role: 'admin', status: 'active' },
            { id: '2', name: 'Sam Rivera', email: 'sam.rivera@example.test', role: 'staff', status: 'active' },
            { id: '3', name: null, email: 'newcomer@example.test', role: 'member', status: 'invited' },
        ]}
        roles={['staff', 'member', 'guest', 'restricted']}
        canManage
        onInvite={async () => {}}
    />
)
