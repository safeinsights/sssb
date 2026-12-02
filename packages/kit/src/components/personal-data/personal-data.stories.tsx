import { Stack } from '@mantine/core'
import type {
    PersonalDataOperatorRow,
    PersonalDataPersonFound,
    PersonalDataSelfView,
} from '../../core/personal-data-view'
import { PersonalDataHeldNoticeScreen } from './held-notice-screen'
import { PersonalDataRequestsScreen } from './requests-screen'
import { YourDataSection } from './your-data-section'

const accepted = () => Promise.resolve()
const refused = () => Promise.reject(new Error('refused'))

const base: PersonalDataSelfView = {
    email: 'ada.keeper@example.test',
    offers: { export: true, erase: 'immediate', holdDays: 14 },
    erase: null,
    export: null,
}

const section = (view: PersonalDataSelfView, onRequestErase: (email: string) => Promise<void> = accepted) => (
    <Stack maw={640} p="md">
        <YourDataSection
            view={view}
            onRequestExport={accepted}
            onDownload={() => {}}
            onRequestErase={onRequestErase}
            onCancelErase={accepted}
        />
    </Stack>
)

/** Nothing requested yet: a copy can be asked for, and erasure starts from a confirm box. */
export const YourDataNothingRequested = () => section(base)

/** The same, where an operator has to approve an erasure first. */
export const YourDataEraseByRequest = () => section({ ...base, offers: { ...base.offers, erase: 'request' } })

/** A copy that is ready to download. */
export const YourDataExportDone = () =>
    section({
        ...base,
        export: { requestId: 'exp-1', state: 'done', expiresAt: '2026-12-15T09:00:00Z', tooLarge: false },
    })

/** A copy that was too large to prepare automatically. */
export const YourDataExportTooLarge = () =>
    section({ ...base, export: { requestId: 'exp-2', state: 'blocked', expiresAt: null, tooLarge: true } })

/** An erasure on hold, which the person may still cancel. */
export const YourDataEraseHeld = () =>
    section({
        ...base,
        erase: { requestId: 'era-1', state: 'held', holdUntil: '2026-12-15T09:00:00Z', canCancel: true },
    })

/** The server refuses the erasure: the error is said and the confirm box stays. */
export const YourDataEraseRefused = () => section(base, refused)

const rows: PersonalDataOperatorRow[] = [
    {
        requestId: 'era-1',
        kind: 'erase',
        state: 'requested',
        email: 'ada.keeper@example.test',
        holdUntil: null,
        pauseReason: null,
        lastError: null,
        createdAt: '2026-12-01T09:00:00Z',
        actions: ['approve', 'pause', 'cancel'],
    },
    {
        requestId: 'era-2',
        kind: 'erase',
        state: 'held',
        email: 'cy.rigger@example.test',
        holdUntil: '2026-12-15T09:00:00Z',
        pauseReason: null,
        lastError: null,
        createdAt: '2026-12-01T10:00:00Z',
        actions: ['pause', 'cancel'],
    },
    {
        requestId: 'era-3',
        kind: 'erase',
        state: 'paused',
        email: 'dee.docker@example.test',
        holdUntil: '2026-12-10T09:00:00Z',
        pauseReason: 'handover',
        lastError: null,
        createdAt: '2026-11-28T10:00:00Z',
        actions: ['resume', 'cancel'],
    },
]

const person: PersonalDataPersonFound = {
    userId: 'user-1',
    name: 'Ada Keeper',
    emails: ['ada.keeper@example.test'],
    openErase: false,
    openExport: true,
}

const operators = (props: {
    requests?: readonly PersonalDataOperatorRow[]
    found?: PersonalDataPersonFound | null | 'not-found'
}) => (
    <PersonalDataRequestsScreen
        requests={props.requests ?? rows}
        found={props.found ?? null}
        acceptanceHits={[
            {
                pseudonym: 'p-7f3a',
                acceptances: [{ agreementId: 'terms', version: 3, acceptedAt: '2026-03-04T12:00:00Z' }],
            },
        ]}
        onFind={accepted}
        onApprove={accepted}
        onPause={accepted}
        onResume={accepted}
        onCancel={accepted}
        onRequestExportFor={accepted}
        onRequestEraseFor={accepted}
        onFindAcceptances={accepted}
    />
)

/** The operators' screen with open requests and a person already found. */
export const OperatorsWithRequests = () => operators({ found: person })

/** The operators' screen with nothing open and an address nobody has. */
export const OperatorsEmpty = () => operators({ requests: [], found: 'not-found' })

/** What a team admin sees from a held notice. */
export const HeldNotice = () => (
    <PersonalDataHeldNoticeScreen
        notice={{ requestId: 'era-2', email: 'cy.rigger@example.test', holdUntil: '2026-12-15T09:00:00Z' }}
        paused={false}
        onPause={accepted}
    />
)

/** The held notice once the admin paused it. */
export const HeldNoticePaused = () => (
    <PersonalDataHeldNoticeScreen
        notice={{ requestId: 'era-2', email: 'cy.rigger@example.test', holdUntil: '2026-12-15T09:00:00Z' }}
        paused
        onPause={accepted}
    />
)

/** An admin with nothing to act on: one neutral sentence, whatever the reason. */
export const HeldNoticeNothingToDo = () => (
    <PersonalDataHeldNoticeScreen notice={null} paused={false} onPause={accepted} />
)
