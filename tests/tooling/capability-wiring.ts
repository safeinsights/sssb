/**
 * THE CAPABILITY WIRING REGISTRY (safeinsights/sssb#864): every capability SSSB ships that does nothing in an app until
 * the app wires it (a route at a path the kit's screens or clients call, a page that renders a kit screen, a seam export
 * the kit reads), with how an adopter's agent wires it without copying the reference app: a handler the kit exports
 * for a route file to mount in one line, or a plugin command (`plugins/sssb/commands/`) that walks it. Where it has
 * neither yet, `gap` names the open issue that will give it one.
 *
 * `capability-wiring.test.ts` holds it to the tree:
 *   - each entry has a handler or a command, or else a gap, never both;
 *   - every kit export named here exists, a handler is a route handler (an export named for an HTTP verb,
 *     `inviteToTeamPOST`) or a kit function a starter route calls in a one-line `export const <VERB> = …`, and a
 *     command names one of its entry's kit modules or exports;
 *   - every route handler the kit publishes (an export of a published subpath) is named by exactly one entry, and an
 *     export form the test cannot read fails it;
 *   - each mount exists and loads one of its entry's kit modules, a mounted entry's every route handler is mounted
 *     under its verb by a starter route, every starter route that mounts a kit route handler is listed under that
 *     handler's entry, and no starter source imports a name an `omitted` entry lists.
 * A new capability adds its entry in the change that ships it.
 *
 * Out of scope by design: routes whose code is the app's own (its domain's routes, `api/health`, a `service/` route
 * over `withServiceCaller` or the machine-upload helpers, a Simulator actor of its own), and registrations of the app's
 * own vocabulary (entities, job, notification and webhook kinds, tours, presets), which the plugin's `new-*` commands
 * cover and the conformance suite checks. So are the pages of the generated app's own frame that mount no route of
 * their own (sign-in, the security page, the layouts): every generated app has them, and the conformance suite holds
 * the security page (`second-factor-page`).
 *
 * Maintainer-only: this file is SSSB's and never ships (no package's `files` reaches `tests/`).
 * `docs/decisions/2026-12-21-capability-wiring-registry.md` says why.
 */

/** Names a kit module (by its published specifier, `@sssb/kit/<subpath>`) exports. */
export interface KitNames {
    readonly module: string
    readonly names: readonly string[]
}

export interface Capability {
    /** Kebab-case, unique. */
    readonly id: string
    /** What the capability is, in a line. */
    readonly what: string
    /** What an app's route file mounts in one line: kit route handlers, or the kit functions a one-line verb export calls. */
    readonly handlers?: readonly KitNames[]
    /** Plugin commands (`plugins/sssb/commands/<name>.md`) that walk the wiring. */
    readonly commands?: readonly string[]
    /** Kit screens, hooks and helpers the wiring renders or calls besides its handlers. */
    readonly components?: readonly KitNames[]
    /**
     * Where the starter (`apps/starter`, the generated app's template) wires it, paths relative to the app, each file
     * loading one of the entry's kit modules; or why it does not.
     */
    readonly starter: { readonly mounts: readonly string[] } | { readonly omitted: string }
    /** No handler and no command yet: the open issue in safeinsights/sssb that tracks giving it one. */
    readonly gap?: number
}

export const capabilities: readonly Capability[] = [
    {
        id: 'session',
        what: "Switching the session's active team, and signing out.",
        handlers: [{ module: '@sssb/kit/server-lib/session-handlers', names: ['switchTeamPOST', 'signOutPOST'] }],
        starter: { mounts: ['src/app/api/auth/org/route.ts', 'src/app/api/auth/signout/route.ts'] },
    },
    {
        id: 'simulated-session',
        what: 'Signing in as a seeded person, and accepting an invitation, in the simulated world (404 outside it).',
        handlers: [
            { module: '@sssb/kit/server-lib/simulated-session-handlers', names: ['devSignInPOST', 'acceptInvitePOST'] },
        ],
        starter: { mounts: ['src/app/api/auth/dev-signin/route.ts', 'src/app/api/auth/accept-invite/route.ts'] },
    },
    {
        id: 'team-management',
        what: "A team's managers invite, revoke invitations, change and remove members, and rename the team.",
        handlers: [
            {
                module: '@sssb/kit/server-lib/team-handlers',
                names: [
                    'inviteToTeamPOST',
                    'revokeInviteDELETE',
                    'changeMemberRolePUT',
                    'removeMemberDELETE',
                    'renameTeamPUT',
                ],
            },
        ],
        components: [
            { module: '@sssb/kit/components/org-screen', names: ['OrgScreen'] },
            { module: '@sssb/kit/components/team-actions', names: ['useTeamActions'] },
            { module: '@sssb/kit/server-lib/team', names: ['teamScreenProps'] },
            { module: '@sssb/kit/server-lib/accept-invite-page', names: ['AcceptInvitationPage'] },
        ],
        starter: {
            mounts: [
                'src/app/api/org/route.ts',
                'src/app/api/org/invites/route.ts',
                'src/app/api/org/invites/[id]/route.ts',
                'src/app/api/org/members/[id]/route.ts',
                'src/app/[locale]/(protected)/org/page.tsx',
                'src/app/[locale]/(protected)/org/team-glue.tsx',
                'src/app/[locale]/accept-invite/page.tsx',
            ],
        },
    },
    {
        id: 'notification-bell',
        what: "A person's in-app notices: the bell's feed and marking them read.",
        handlers: [
            {
                module: '@sssb/kit/server-lib/notification-handlers',
                names: ['notificationsGET', 'markNotificationsReadPOST'],
            },
        ],
        commands: ['new-notification-kind'],
        components: [
            {
                module: '@sssb/kit/components/notifications/notification-bell',
                names: ['NotificationBell', 'useNotificationFeed'],
            },
        ],
        starter: {
            mounts: [
                'src/app/api/notifications/route.ts',
                'src/app/api/notifications/read/route.ts',
                'src/app/[locale]/(protected)/frame-glue.tsx',
            ],
        },
    },
    {
        id: 'notification-preferences',
        what: 'The preferences grid: which kinds a person receives, on which channels.',
        // `/sssb:new-notification-kind` points at the reference app's route to copy, which is not wiring.
        gap: 1181,
        components: [
            {
                module: '@sssb/kit/components/notifications/notification-prefs-section',
                names: ['NotificationPrefsSection'],
            },
        ],
        starter: {
            omitted:
                'The generated app offers no preferences grid: with no stored opt-out, every kind is delivered on every channel the app delivers on.',
        },
    },
    {
        id: 'personal-data-self',
        what: "A person's own data: their view, a copy, its download, asking to be erased, and cancelling that.",
        handlers: [
            {
                module: '@sssb/kit/server-lib/personal-data-handlers',
                names: [
                    'ownDataGET',
                    'askForOwnCopyPOST',
                    'downloadOwnCopyGET',
                    'askToBeErasedPOST',
                    'cancelErasurePOST',
                ],
            },
        ],
        components: [{ module: '@sssb/kit/components/personal-data/your-data-section', names: ['YourDataSection'] }],
        starter: {
            mounts: [
                'src/app/api/personal-data/route.ts',
                'src/app/api/personal-data/export/route.ts',
                'src/app/api/personal-data/export/[id]/download/route.ts',
                'src/app/api/personal-data/erase/route.ts',
                'src/app/api/personal-data/requests/[id]/cancel/route.ts',
                'src/app/[locale]/(protected)/profile/profile-glue.tsx',
            ],
        },
    },
    {
        id: 'personal-data-operators',
        what: "Operators' requests list, approvals, pauses, resumes, copies and erasures for a person, and a held notice.",
        // The screens' client glue is still the reference app's to copy: safeinsights/sssb#493.
        handlers: [
            {
                module: '@sssb/kit/server-lib/personal-data-operator-handlers',
                names: [
                    'openRequestsGET',
                    'heldNoticeGET',
                    'findPersonPOST',
                    'approveErasurePOST',
                    'pauseErasurePOST',
                    'resumeErasurePOST',
                    'copyForPersonPOST',
                    'eraseForPersonPOST',
                    'eraseWithoutAccountPOST',
                    'findAcceptancesPOST',
                ],
            },
        ],
        components: [
            { module: '@sssb/kit/components/personal-data/requests-screen', names: ['PersonalDataRequestsScreen'] },
            {
                module: '@sssb/kit/components/personal-data/held-notice-screen',
                names: ['PersonalDataHeldNoticeScreen'],
            },
        ],
        starter: {
            omitted:
                "The generated app mounts no operators' screens: an app that offers them mounts these (personal-data topic).",
        },
    },
    {
        id: 'personal-tokens',
        what: 'Personal API tokens: a person lists, mints and revokes their own.',
        handlers: [
            {
                module: '@sssb/kit/server-lib/personal-token-handlers',
                names: ['personalTokensGET', 'mintPersonalTokenPOST', 'revokePersonalTokenDELETE'],
            },
        ],
        components: [
            {
                module: '@sssb/kit/components/personal-tokens/personal-tokens-section',
                names: ['PersonalTokensSection'],
            },
        ],
        starter: {
            omitted: 'Tokens are an offer an app chooses (docs/decisions/2026-12-18-personal-api-tokens-phase-1.md).',
        },
    },
    {
        id: 'cli-login',
        what: 'The command-line login: a person approves a loopback CLI, which trades the code for a token.',
        handlers: [
            { module: '@sssb/kit/server-lib/cli-login-handlers', names: ['approveCliLoginPOST', 'cliLoginTokenPOST'] },
        ],
        components: [{ module: '@sssb/kit/components/cli-login/cli-login-approval', names: ['CliLoginApproval'] }],
        starter: { omitted: 'It issues personal tokens, which the generated app does not offer.' },
    },
    {
        id: 'device-login',
        what: 'The device login: a CLI the browser cannot reach polls while the person types its code and approves.',
        handlers: [
            {
                module: '@sssb/kit/server-lib/device-login-handlers',
                names: [
                    'startDeviceLoginPOST',
                    'deviceLoginTokenPOST',
                    'deviceLoginLookupPOST',
                    'deviceLoginDecidePOST',
                ],
            },
        ],
        components: [{ module: '@sssb/kit/components/cli-login/device-approval', names: ['DeviceApproval'] }],
        starter: { omitted: 'It issues personal tokens, which the generated app does not offer.' },
    },
    {
        id: 'webhook-endpoints',
        what: "A team's outbound webhook endpoints and their deliveries.",
        handlers: [
            {
                module: '@sssb/kit/server-lib/webhook-endpoint-handlers',
                names: [
                    'webhookEndpointsGET',
                    'createWebhookEndpointPOST',
                    'updateWebhookEndpointPATCH',
                    'deleteWebhookEndpointDELETE',
                    'webhookDeliveriesGET',
                ],
            },
        ],
        commands: ['new-webhook-event'],
        components: [
            {
                module: '@sssb/kit/components/webhook-endpoints-card',
                names: ['WebhookEndpointsCard', 'WebhookDeliveriesCard'],
            },
        ],
        starter: {
            mounts: [
                'src/app/api/webhook-endpoints/route.ts',
                'src/app/api/webhook-endpoints/[id]/route.ts',
                'src/app/api/webhook-deliveries/route.ts',
                'src/app/[locale]/(protected)/org/team-glue.tsx',
            ],
        },
    },
    {
        id: 'simulator-panel',
        what: "The Simulator panel's server side on the app's own `pnpm dev` (404 outside simulated mode).",
        handlers: [{ module: '@sssb/kit/server-lib/simulator-routes', names: ['simulatorGET', 'simulatorPOST'] }],
        components: [{ module: '@sssb/kit/components/simulator/simulator-host', names: ['SimulatorHost'] }],
        starter: { mounts: ['src/app/api/simulator/[...path]/route.ts', 'src/app/[locale]/layout.tsx'] },
    },
    {
        id: 'simulator-ticker',
        what: "The Simulator Jobs tab's dev ticker control, which shows only where the app's own route answers.",
        gap: 152,
        starter: { omitted: 'The kit serves no ticker route yet; `pnpm tick` and `DEV_TICK_SECONDS` tick without it.' },
    },
    {
        id: 'simulated-storage-downloads',
        what: 'Signed download links in the simulated world, served at `/api/storage/[...key]` (404 outside it).',
        handlers: [{ module: '@sssb/kit/server-lib/simulated-storage-handlers', names: ['simulatedDownloadGET'] }],
        starter: { omitted: 'The generated app declares storage `none` (`config/ports.ts`).' },
    },
    {
        id: 'simulated-upload-target',
        what: "The simulated world's upload target, `/api/storage-upload`, where the fake storage points a browser upload.",
        gap: 1176,
        components: [{ module: '@sssb/kit/adapters/fake/storage', names: ['verifyUploadFields'] }],
        starter: { omitted: 'The generated app declares storage `none` (`config/ports.ts`).' },
    },
    {
        id: 'scheduled-tick',
        what: 'The scheduled-work tick a scheduler posts to, behind the shared webhook secret.',
        handlers: [
            { module: '@sssb/kit/server-lib/scheduled-tick', names: ['scheduledTickResponse'] },
            { module: '@sssb/kit/service-auth/webhook', names: ['withWebhookSecret'] },
        ],
        starter: { mounts: ['src/app/api/webhooks/cron/route.ts'] },
    },
    {
        id: 'team-schedules',
        what: "A recurring job kind every team runs, given its schedule in a deployment (the jobs seam's `teamSchedules`).",
        commands: ['new-job'],
        components: [{ module: '@sssb/kit/core/schedules', names: ['ScheduleSpec'] }],
        starter: { omitted: 'The generated app registers no job kinds.' },
    },
    {
        id: 'job-completion-webhook',
        what: "The CodeBuild runner's completion webhook, where a job's build reports its end.",
        gap: 1175,
        components: [{ module: '@sssb/kit/db/jobs', names: ['recordWebhookCompletion'] }],
        starter: { omitted: 'The generated app runs its jobs in process (`config/ports.ts`).' },
    },
    {
        id: 'inbound-email',
        what: "The mail provider's inbound webhook, which feeds a message to the app's inbound handlers.",
        gap: 1174,
        components: [
            { module: '@sssb/kit/inbound-email/intake', names: ['intakeInboundEmail'] },
            { module: '@sssb/kit/service-auth/mailgun', names: ['mailgunSenderVerdict'] },
        ],
        starter: { omitted: 'The generated app declares inbound email `none` (`config/ports.ts`).' },
    },
    {
        id: 'audit-list',
        what: "A team's activity page: the audit trail as a filtered, paged list.",
        gap: 1164,
        components: [
            { module: '@sssb/kit/server-lib/audit-list', names: ['loadAuditPage'] },
            { module: '@sssb/kit/components/audit-list-screen', names: ['AuditListScreen'] },
        ],
        starter: { omitted: 'The generated app mounts no activity page on the server yet.' },
    },
    {
        id: 'profile',
        what: "A person's own name, language and display time zone, saved through the auth port.",
        gap: 1172,
        components: [{ module: '@sssb/kit/components/profile-screen', names: ['ProfileScreen'] }],
        starter: { omitted: "The generated app's profile shows the person's data, and edits nothing of the account." },
    },
    {
        id: 'team-time-zone',
        what: "A team's display time zone, which its admins set.",
        gap: 1173,
        components: [
            { module: '@sssb/kit/components/time-zone', names: ['OrgTimeZoneCard'] },
            { module: '@sssb/kit/db/org-time-zone', names: ['setOrgTimeZone'] },
        ],
        starter: { omitted: 'The generated app shows no team time zone card.' },
    },
    {
        id: 'agreements',
        what: "Accepting a team's agreements, through the gate a protected layout puts before its pages.",
        gap: 1177,
        components: [
            { module: '@sssb/kit/components/agreements/agreement-gate', names: ['AgreementGate'] },
            { module: '@sssb/kit/db/agreements', names: ['recordAcceptance'] },
        ],
        starter: { omitted: 'The generated app seeds no agreements and registers no gates.' },
    },
    {
        id: 'page-views',
        what: "Page-view analytics, which also give the Simulator a person's last page.",
        gap: 1178,
        starter: { omitted: 'The generated app captures no page views.' },
    },
]
