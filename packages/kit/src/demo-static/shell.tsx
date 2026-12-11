import { findOrg, findTenant, type SeedPerson } from '@sssb/app-config/seed'
import { presets } from '@sssb/app-config/presets'
import { Anchor, Badge, Button, Group } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { AcceptancesSection } from '../components/agreements/acceptances-section'
import { AgreementAdvisoryBanner } from '../components/agreements/agreement-advisory-banner'
import { AgreementGate } from '../components/agreements/agreement-gate'
import { AppHeader } from '../components/app-header'
import { AcceptInviteScreen, type AcceptInviteState } from '../components/auth/accept-invite-screen'
import { OrgSwitcher } from '../components/auth/org-switcher'
import { PeoplePicker } from '../components/auth/people-picker'
import { SecurityScreen } from '../components/auth/security-screen'
import { useSecondFactorStepUp } from '../components/auth/second-factor-step-up'
import { SignInScreen } from '../components/auth/sign-in-screen'
import { UserMenu } from '../components/auth/user-menu'
import { SimulatorPanel, type SimulatorExtraTab } from '../components/simulator/simulator-panel'
import type { ScrubResult } from '../components/simulator/errors-app'
import type { HookDeliveryRow, HookEndpointRow } from '../components/simulator/hooks-app'
import { DemoBanner } from '../components/demo-banner'
import { NotificationBell } from '../components/notifications/notification-bell'
import { NotificationPrefsSection } from '../components/notifications/notification-prefs-section'
import { OrgScreen, type OrgMember } from '../components/org-screen'
import { YourDataSection } from '../components/personal-data/your-data-section'
import { ProfileScreen } from '../components/profile-screen'
import { WebhookEndpointsCard } from '../components/webhook-endpoints-card'
import { type Locale, LOCALES } from '../core/locale'
import { NOTIFICATION_CHANNELS_IN_USE, unreadCount } from '../core/notifications'
import { resolveWorldStart } from '../core/presets'
import { canManageOrg, grantableRoles } from '../core/roles'
import { WEBHOOK_ENDPOINTS_OFFERED, WEBHOOK_EVENT_KINDS } from '../core/webhook-events'
import { scrubEvent } from '../observability/scrub'
import { AUDIT_ROUTE, AuditListRoute } from './audit-list-route'
import { go } from './hash-route'
import { PersonalDataHeldNoticeRoute, PersonalDataOperatorsRoute } from './personal-data-screens'
import { useTours } from './tour/use-tours'
import type { DemoWorld } from './contracts'

/**
 * The static demo's SHELL: the frame every app-on-SSSB gets for free from `file://` — the header, the
 * framework's own screens (sign-in, accept-invite, profile, team, the blocking access gate), the
 * Simulator panel wired to the whole simulated world, the tour engine that can drive all of it
 * (./tour/), and the routing between them.
 *
 * An app's composition root supplies only the parts that are its own: its landing screen, its nav, its
 * dashboard, and its Simulator tabs. Everything else here is the same code the server host renders —
 * these screens are router-agnostic precisely so this file can exist (ADR-0006).
 */

async function runServerErrorScenario(): Promise<ScrubResult> {
    // Mirrors /api/dev/error's synthetic payload — the static shell has no server, so the
    // "server" scenario just scrubs the same shape entirely in the browser.
    const base = {
        message: 'Test error (server) from Simulator',
        request: {
            headers: {
                cookie: 'session=SECRET_COOKIE_VALUE',
                authorization: 'Bearer SECRET_TOKEN',
                'x-api-key': 'SECRET_API_KEY',
                'user-agent': 'DevErrorsDemo/1.0',
            },
            cookies: { session: 'SECRET_COOKIE_VALUE' },
            query_string: 'token=SECRET_QUERY',
        },
        user: { id: 'user_123', email: 'user@example.com', ip_address: '203.0.113.7' },
    }
    return { raw: structuredClone(base), scrubbed: scrubEvent(structuredClone(base)) }
}

export interface DemoShellProps {
    world: DemoWorld
    locale: Locale
    onLocaleChange: (locale: Locale) => void
    /** The app's signed-out landing screen — the welcome route, and the fallback for anything unknown. */
    welcome: ReactNode
    /** The app's primary nav, slotted into the framework header. */
    nav: ReactNode
    /** The app's dashboard. Called ONLY once a person is signed in and no gate blocks them, so it
     *  gets a non-null person rather than having to re-check what the shell already decided. */
    dashboard: (person: SeedPerson) => ReactNode
    /** App-registered Simulator tabs (@sssb/app-config/simulator), composed by the app. */
    extraTabs: SimulatorExtraTab[]
    /** The product's display name for the header. REQUIRED, and passed straight to AppHeader — see the
     *  note there on why the framework catalog no longer carries a default for it. */
    appName: ReactNode
    /** The app's legal links or text for the sign-in and accept-invite screens, as its server pages pass them. */
    legal?: ReactNode
}

/** The twin of the age the showcase's endpoint and invitation routes ask for. */
const GRANT_STEP_UP_MINUTES = 10

export function DemoShell({
    world,
    locale,
    onLocaleChange,
    welcome,
    nav,
    dashboard,
    extraTabs,
    appName,
    legal,
}: DemoShellProps) {
    const t = useTranslations('shell')
    const tRequests = useTranslations('personalDataRequests')
    const tOrg = useTranslations('org')
    const tActivity = useTranslations('auditList')
    // An invitation the step-up refused: the world did not run, so it has no error of its own to show.
    const [inviteRefused, setInviteRefused] = useState(false)
    const { person, tenant, org, activeOrgSlug, name, route } = world
    const pd = world.personalData
    // A person whose session lacks a required second factor is kept on the security screen, as the server keeps them;
    // a route they ask for meanwhile is where they are going once they have signed in again.
    const pending = person !== null && world.pendingSecondFactor
    const personId = person?.id ?? ''
    // The demo has no server to answer a step-up, so the sensitive action's call answers it here.
    const stepUp = useSecondFactorStepUp(world.secondFactorClient, { securityHref: '#/security' })
    /** The twin of a route that asks for a recent second factor before it grants something: refused rejects. */
    const granting = async (grant: () => unknown) => {
        const answered = await stepUp.run(async () => {
            const asked = world.stepUpNeeded(GRANT_STEP_UP_MINUTES)
            if (asked) return Response.json({ error: 'second-factor-step-up', ...asked }, { status: 403 })
            await grant()
            return new Response(null, { status: 204 })
        })
        if (!answered.ok) throw new Error('a recent second factor was not proved')
    }
    const [asked, setAsked] = useState({ personId: '', route: 'dashboard' })
    // Where this person was going: never where somebody else was.
    const destination = asked.personId === personId ? asked.route : 'dashboard'
    // Signing in again moves the hash itself, before this effect hears that the person has gone.
    const leaving = useRef(false)
    useEffect(() => {
        if (!pending) return
        leaving.current = false
        // The hash is read as it is now, never from the route: a second change can arrive before the first is heard.
        const requested = () => window.location.hash.replace(/^#\/?/, '')
        const elsewhere = (wanted: string) => wanted !== 'security' && !wanted.startsWith('accept-invite/')
        const keep = () => {
            const wanted = requested()
            if (leaving.current || !elsewhere(wanted)) return
            if (wanted !== '') setAsked({ personId, route: wanted })
            go('security')
        }
        if (elsewhere(requested())) go('security')
        window.addEventListener('hashchange', keep)
        return () => window.removeEventListener('hashchange', keep)
    }, [pending, personId])
    // Signing in always lands on the dashboard, so a person who signed in again to finish is sent on from there.
    const returning = useRef<{ personId: string; route: string } | null>(null)
    useEffect(() => {
        if (person === null || pending || returning.current === null) return
        if (returning.current.personId === person.id) go(returning.current.route)
        returning.current = null
    }, [person, pending])
    // Scripted walkthroughs. The engine reads the app's registered tours off the seam itself, so an
    // app gets the Tours tab (and the ghost cursor) by registering a tour and nothing else. This host
    // can start a tour from `'reset'` or from any registered demo preset — both are in-memory and
    // instant, so unlike the server host the tour never has to survive a reload to start. A SAVED
    // snapshot lives in a server's `.data/`, which this host does not have: answering false records the
    // tour's start as a miss, so a tour that only works on a server fails the `file://` walkthrough gate.
    // The preset a load is replaying for. Static replays run one step per commit, so a load takes several
    // renders; while it does, the Snapshots tab disables the other world rewrites, as the server host does.
    const [busyPreset, setBusyPreset] = useState<string | null>(null)
    // Only the LATEST load may clear it: a second load (or a tour starting from a preset) resets the
    // world, which settles the first load's promise — and that settle must not mark the world idle while
    // the second one is still replaying.
    const loadSeq = useRef(0)
    function loadPreset(id: string): Promise<boolean> {
        const mine = (loadSeq.current += 1)
        setBusyPreset(id)
        return world.applyPreset(id).finally(() => {
            if (loadSeq.current === mine) setBusyPreset(null)
        })
    }

    const tours = useTours({
        onSnapshot: async (snapshot) => {
            const start = resolveWorldStart(snapshot, presets)
            if (start.kind === 'reset') world.resetWorld()
            if (start.kind === 'preset') return loadPreset(start.preset.id)
            return start.kind === 'reset'
        },
        // The tour stage reads the People tab's own rows and switches through its own path, in memory here.
        stage: {
            people: () => world.people,
            viewpoint: () => world.viewpoint,
            select: async (key) => {
                if (!world.people.some((row) => row.key === key)) return false
                world.selectPerson(key)
                return true
            },
            // Rebuilt each render, and read by the engine through the latest one: the world as it is now.
            mail: async () => world.mail.all,
            jobs: async () => world.jobs,
        },
    })

    const signInScreen = (
        <SignInScreen
            legal={legal}
            body={
                <PeoplePicker
                    people={world.allPeople.map((p) => ({
                        id: p.id,
                        name: p.name,
                        role: p.memberships[0]?.role ?? '',
                        tenantName: findTenant(p.tenantSlug)?.name ?? p.tenantSlug,
                    }))}
                    onPick={(personId) => Promise.resolve(world.signIn(personId))}
                    onVerify={world.verifySignIn}
                />
            }
        />
    )

    const screen = (() => {
        if (route === '') return welcome

        if (route.startsWith('accept-invite/')) {
            const inviteId = route.slice('accept-invite/'.length)
            const invite = world.invites.find((i) => i.id === inviteId)
            const inviteOrg = invite ? findOrg(invite.orgSlug) : undefined
            const state: AcceptInviteState =
                invite && inviteOrg
                    ? {
                          kind: 'valid',
                          inviteId: invite.id,
                          orgName: inviteOrg.name,
                          role: invite.role,
                          email: invite.email,
                      }
                    : { kind: 'invalid' }
            return (
                <AcceptInviteScreen
                    state={state}
                    error={null}
                    onAccept={async ({ name: acceptedName }) => {
                        if (state.kind !== 'valid') return
                        world.acceptInvite(state.inviteId, acceptedName)
                    }}
                    onSignIn={() => go('')}
                    legal={legal}
                />
            )
        }

        if (!person) return signInScreen
        // Before the gates and every screen of the app's: nothing but the security screen is theirs yet.
        if (pending) {
            return (
                <SecurityScreen
                    key={person.id}
                    client={world.secondFactorClient}
                    initial={world.secondFactorState}
                    pending={{
                        returnTo: `#/${destination}`,
                        signInAgain: () => {
                            leaving.current = true
                            returning.current = { personId: person.id, route: destination }
                            world.signOut()
                            go(destination)
                        },
                    }}
                />
            )
        }
        // A blocking access gate replaces the app with its resolution flow — the same interstitial the
        // real protected layout renders instead of children.
        if (world.blockingAgreement) {
            const gated = world.blockingAgreement
            return (
                <AgreementGate
                    agreement={gated}
                    onAccept={async () => {
                        world.acceptAgreement(gated.id)
                    }}
                />
            )
        }
        // The held notice's page: `personal-data/held/<id>`, for whoever may pause that erasure.
        if (route.startsWith('personal-data/held/')) {
            const requestId = route.slice('personal-data/held/'.length)
            return <PersonalDataHeldNoticeRoute key={requestId} data={pd} requestId={requestId} />
        }
        // The team's activity (`org/activity?…`), for those who may manage the team; anyone else gets the team page,
        // as the server's page sends them.
        const [path, search = ''] = route.split('?')
        const isActivity = path === AUDIT_ROUTE
        if (isActivity && canManageOrg(world.roleInOrg(person, activeOrgSlug))) {
            return (
                <AuditListRoute
                    key={`${tenant.slug}/${activeOrgSlug}`}
                    entries={world.auditEntries}
                    members={world.allPeople
                        .filter(
                            (p) =>
                                p.tenantSlug === tenant.slug && p.memberships.some((m) => m.orgSlug === activeOrgSlug),
                        )
                        .map((p) => ({ id: p.id, name: p.name, email: p.email, status: 'active' }))}
                    tenantSlug={tenant.slug}
                    orgSlug={activeOrgSlug}
                    search={search}
                />
            )
        }
        switch (isActivity ? 'org' : route) {
            case 'signin':
                return welcome
            case 'dashboard':
                return dashboard(person)
            case 'security':
                // Keyed by person: the screen starts from the state it is given, so another person gets a screen of their own.
                return (
                    <SecurityScreen
                        key={person.id}
                        client={world.secondFactorClient}
                        initial={world.secondFactorState}
                    />
                )
            case 'profile':
                return (
                    <ProfileScreen
                        initial={{ name, locale }}
                        secondFactor={world.secondFactorState}
                        onSecurity={() => go('security')}
                        email={person.email}
                        locales={[...LOCALES]}
                        onSave={async (values) => {
                            world.saveProfile({ name: values.name })
                            onLocaleChange(values.locale as Locale)
                        }}
                        extraSection={
                            <>
                                <NotificationPrefsSection
                                    prefs={world.notifPrefs[`${person.id}:${activeOrgSlug}`] ?? []}
                                    onToggle={async (kind, channel, enabled) =>
                                        world.toggleNotifPref(kind, channel, enabled)
                                    }
                                />
                                <AcceptancesSection
                                    acceptances={world.acceptances
                                        .filter((x) => x.userId === person.id)
                                        .map((x) => {
                                            const a = world.agreements.find((ag) => ag.id === x.agreementId)
                                            return {
                                                agreementId: x.agreementId,
                                                title: a?.title ?? x.agreementId,
                                                kind: a?.kind ?? '',
                                                version: x.version,
                                                acceptedAt: x.acceptedAt,
                                            }
                                        })
                                        .sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt))}
                                />
                                {pd.selfView ? (
                                    <YourDataSection
                                        view={pd.selfView}
                                        onRequestExport={pd.requestExport}
                                        onDownload={pd.downloadExport}
                                        onRequestErase={pd.requestErase}
                                        onCancelErase={pd.cancelErase}
                                    />
                                ) : null}
                            </>
                        }
                    />
                )
            case 'personal-data':
                // The operators' page; anyone else is sent to the dashboard, as the server's page does.
                return pd.isOperator ? <PersonalDataOperatorsRoute data={pd} /> : dashboard(person)
            case 'org': {
                const canManage = canManageOrg(world.roleInOrg(person, activeOrgSlug))
                const members: OrgMember[] = world.allPeople
                    .filter((p) => p.memberships.some((m) => m.orgSlug === activeOrgSlug))
                    .map((p) => ({
                        id: p.id,
                        name: p.name,
                        email: p.email,
                        role: world.roleInOrg(p, activeOrgSlug),
                        status: 'active',
                    }))
                const invitedMembers: OrgMember[] = world.invites
                    .filter((invite) => invite.orgSlug === activeOrgSlug)
                    .map((invite) => ({
                        id: invite.id,
                        name: null,
                        email: invite.email,
                        role: invite.role,
                        status: 'invited' as const,
                    }))
                const viewerRole = world.roleInOrg(person, activeOrgSlug)
                return (
                    <OrgScreen
                        orgName={world.orgName(org.slug)}
                        members={[...members, ...invitedMembers]}
                        roles={[...grantableRoles(viewerRole)]}
                        canManage={canManage}
                        error={world.inviteError ?? (inviteRefused ? tOrg('inviteFailed') : null)}
                        // Team management's twins (safeinsights/sssb#123), refusing what the server's handlers refuse.
                        viewer={{ id: person.id, role: viewerRole }}
                        onChangeRole={(memberId, role) => granting(() => world.changeMemberRole(memberId, role))}
                        onRemove={(memberId) => granting(() => world.removeMember(memberId))}
                        onRevoke={world.revokeInvite}
                        memberError={world.teamError}
                        {...(canManage && { onRename: world.renameTeam, renameError: world.renameError })}
                        onInvite={async (invite) => {
                            setInviteRefused(false)
                            try {
                                await granting(() => world.sendInvite(invite))
                            } catch (error) {
                                setInviteRefused(true)
                                throw error
                            }
                        }}
                    >
                        {canManage ? (
                            <Anchor href={`#/${AUDIT_ROUTE}`} data-testid="org-activity-link">
                                {tActivity('title')}
                            </Anchor>
                        ) : null}
                        {canManage && WEBHOOK_ENDPOINTS_OFFERED ? (
                            <WebhookEndpointsCard
                                endpoints={world.endpoints
                                    .filter((e) => e.tenantSlug === tenant.slug && e.orgSlug === activeOrgSlug)
                                    .map((e) => ({
                                        id: e.id,
                                        url: e.url,
                                        eventKinds: e.eventKinds,
                                        enabled: e.enabled,
                                        createdAt: '',
                                    }))}
                                eventKindOptions={[...WEBHOOK_EVENT_KINDS]}
                                newSecret={world.newWebhookSecret}
                                onDismissSecret={world.dismissNewWebhookSecret}
                                onCreate={(input) => granting(() => world.createEndpoint(input))}
                                onToggle={async (id, enabled) => world.toggleEndpoint(id, enabled)}
                                onDelete={async (id) => world.deleteEndpoint(id)}
                            />
                        ) : null}
                    </OrgScreen>
                )
            }
            default:
                return welcome
        }
    })()

    return (
        <div style={{ display: 'flex', minHeight: '100vh', alignItems: 'stretch' }}>
            {stepUp.dialog}
            <div style={{ flex: 1, minWidth: 0 }}>
                {person && !pending ? (
                    <AppHeader
                        tenantName={tenant.name}
                        appName={appName}
                        bell={
                            <NotificationBell
                                items={world.notifications
                                    .filter((n) => n.recipientPersonId === person.id)
                                    .map((n) => ({
                                        id: n.id,
                                        kind: n.kind,
                                        payload: n.payload,
                                        readAt: n.readAt,
                                        createdAt: n.createdAt,
                                    }))}
                                unread={unreadCount(
                                    world.notifications
                                        .filter((n) => n.recipientPersonId === person.id)
                                        .map((n) => ({ readAt: n.readAt })),
                                )}
                                onOpen={world.markNotificationsRead}
                                hrefFor={(item) => {
                                    if (item.kind === 'personal-data.erasure-held') {
                                        return `#/personal-data/held/${(item.payload as { requestId: string }).requestId}`
                                    }
                                    // A copy that is ready is downloaded from the profile, as the app's own bell links it.
                                    return item.kind === 'personal-data.export-ready' ? '#/profile' : null
                                }}
                            />
                        }
                        nav={
                            <>
                                {nav}
                                {pd.isOperator ? (
                                    <Button
                                        variant="subtle"
                                        size="xs"
                                        data-testid="nav-personal-data"
                                        onClick={() => go('personal-data')}
                                    >
                                        {tRequests('title')}
                                    </Button>
                                ) : null}
                            </>
                        }
                        controls={
                            <>
                                <OrgSwitcher
                                    orgs={world.orgsForActivePerson.map((o) => ({ slug: o.slug, name: o.name }))}
                                    activeSlug={activeOrgSlug}
                                    onSwitch={world.setActiveOrgSlug}
                                />
                                <UserMenu
                                    user={{ name, email: person.email }}
                                    onProfile={() => go('profile')}
                                    onSecurity={() => go('security')}
                                    onSignOut={world.signOut}
                                />
                            </>
                        }
                    />
                ) : null}
                {world.demoBannerOn ? <DemoBanner /> : null}
                {person && !pending && !world.blockingAgreement && world.advisoryAgreements.length > 0 ? (
                    <AgreementAdvisoryBanner agreements={world.advisoryAgreements} />
                ) : null}
                {screen}
                <Group justify="center" py="sm">
                    <Badge color="orange" variant="filled" radius="sm" data-testid="demo-badge">
                        {t('staticDemoBadge')}
                    </Badge>
                </Group>
            </div>
            <SimulatorPanel
                people={world.people}
                viewpoint={world.viewpoint}
                signedIn={!!person}
                authenticatorCode={world.authenticatorCode}
                onSelect={world.selectPerson}
                onLocaleChange={(next) => onLocaleChange(next as Locale)}
                notices={world.notices}
                mail={{
                    emails: world.mail.scoped,
                    scope: world.mail.scope,
                    onScopeChange: world.mail.setScope,
                    personEmail: world.personEmail,
                    mailSeenAt: world.mail.seenAt,
                    allCount: world.mail.allCount,
                    onOpenLink: world.mail.openLink,
                    onSeen: world.mail.markSeen,
                    onClear: world.mail.clear,
                    onCopyLink: world.mail.copyLink,
                }}
                inbound={{
                    inbound: world.inbound,
                    orgs: world.inboundOrgs,
                    people: world.allPeople.map((p) => ({ email: p.email, name: p.name })),
                    handlers: world.inboundHandlerSlugs,
                    domain: world.inboundDomain,
                    onCompose: world.composeInbound,
                }}
                messages={NOTIFICATION_CHANNELS_IN_USE.includes('sms') ? world.smsMessages : undefined}
                events={world.events}
                audit={world.auditEntries}
                jobs={{
                    jobs: world.jobs,
                    held: world.jobsHeld,
                    onRunPending: world.runPendingJobs,
                    schedules: world.schedules,
                    clock: {
                        offsetMs: world.clock.offsetMs,
                        worldNow: world.clock.worldNowIso,
                        onAdvance: world.clock.advance,
                        onReset: world.clock.reset,
                        onRunDue: world.clock.runDue,
                    },
                }}
                hooks={{
                    endpoints: world.endpoints.map((e): HookEndpointRow => ({
                        id: e.id,
                        url: e.url,
                        eventKinds: e.eventKinds,
                        enabled: e.enabled,
                        tenantSlug: e.tenantSlug,
                        orgSlug: e.orgSlug,
                    })),
                    deliveries: world.deliveries.map((d): HookDeliveryRow => {
                        const endpoint = world.endpoints.find((e) => e.id === d.endpointId)
                        return {
                            id: d.id,
                            endpointUrl: endpoint?.url ?? '',
                            eventKind: d.eventKind,
                            status: d.status,
                            attemptCount: d.attemptCount,
                            nextAttemptAt: new Date(d.nextAttemptAtMs).toISOString(),
                            lastError: d.lastError,
                            createdAt: new Date(d.createdAtMs).toISOString(),
                            deliveredAt: d.deliveredAtMs ? new Date(d.deliveredAtMs).toISOString() : null,
                            tenantSlug: d.tenantSlug,
                            orgSlug: d.orgSlug,
                            signature: d.signature,
                            body: d.body,
                        }
                    }),
                    failingEndpointIds: world.failingEndpointIds,
                    onToggleFail: world.toggleEndpointFailure,
                    onRunDue: world.runDueDeliveriesNow,
                }}
                extraTabs={extraTabs}
                runServerErrorScenario={runServerErrorScenario}
                snapshots={{
                    snapshots: undefined,
                    onReset: world.resetWorld,
                    flags: world.featureFlags,
                    onToggleFlag: world.setFeatureFlag,
                    agreements: world.agreements.map((a) => ({
                        id: a.id,
                        tenantSlug: a.tenantSlug,
                        kind: a.kind,
                        title: a.title,
                        version: a.version,
                        gating: a.gating,
                        currentAcceptances: world.acceptances.filter(
                            (x) => x.agreementId === a.id && x.version >= a.version,
                        ).length,
                        totalAcceptances: world.acceptances.filter((x) => x.agreementId === a.id).length,
                    })),
                    onBumpAgreement: world.bumpAgreement,
                    busyAgreement: null,
                    onLoadPreset: (id) => void loadPreset(id),
                    busyPreset,
                }}
                tours={tours.tab}
                focus={tours.focus}
                expandRequest={tours.expandRequest}
            />
            {tours.overlay}
        </div>
    )
}
