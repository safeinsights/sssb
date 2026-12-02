import type {
    PersonalDataOperatorRow,
    PersonalDataSelfErase,
    PersonalDataSelfExport,
    PersonalDataSelfView,
} from '../core/personal-data-view'
import type { PersonalDataPolicy } from '../core/personal-data'
import {
    OPEN_PERSONAL_DATA_REQUEST_STATES,
    PERSONAL_DATA_REQUEST_STATES,
    type PersonalDataRequest,
    type PersonalDataRequestState,
} from '../db/personal-data'

/**
 * The personal-data screens' view models, built from the request table's rows (safeinsights/sssb#101, ADR-0016
 * decision 8): pure functions, so the routes stay a few lines and the screens (`@sssb/kit/components/personal-data/*`)
 * hold no rule. They decide what is SHOWN, never what is allowed: every action a screen offers is authorized again by
 * the route that carries it out.
 */

// The view types write their state lists out in core, which imports nothing from the database module. These two
// assignments keep the lists in step at compile time: a state the table gains that no view can show, and a view state
// the table does not have, each fail the build.
type ViewState = PersonalDataSelfErase['state'] | PersonalDataSelfExport['state']
const tableStatesAreShown: readonly ViewState[] = PERSONAL_DATA_REQUEST_STATES
const viewStatesAreReal: readonly PersonalDataRequestState[] = [] as ViewState[]
void tableStatesAreShown
void viewStatesAreReal

const EXPORT_STATES: readonly PersonalDataSelfExport['state'][] = [
    'requested',
    'running',
    'done',
    'blocked',
    'cancelled',
    'expired',
]

const isExportState = (state: string): state is PersonalDataSelfExport['state'] =>
    (EXPORT_STATES as readonly string[]).includes(state)

/**
 * The profile's "Your data" view of the signed-in person. `requests` are their own, newest first
 * (`listPersonalDataRequestsOfPerson`); the open erasure and the latest copy come from them. A copy `done` past its
 * `expiresAt` reads as `expired` (the drain moves it on at its next tick, and the download refuses it already).
 * `mayCancel` says whether the person may cancel an erasure (the ability rule: one they started, `requested` or
 * `held`), decided by the caller with the app's abilities, never here.
 */
export function buildSelfView(input: {
    email: string
    policy: Pick<PersonalDataPolicy, 'selfErase' | 'selfExport' | 'holdDays'>
    /** Whether the app keeps storage: a copy is made nowhere else. */
    hasStorage: boolean
    requests: readonly PersonalDataRequest[]
    mayCancel: (request: PersonalDataRequest) => boolean
    now?: Date
}): PersonalDataSelfView {
    const now = input.now ?? new Date()
    const open = input.requests.find(
        (request) =>
            request.kind === 'erase' &&
            (OPEN_PERSONAL_DATA_REQUEST_STATES as readonly string[]).includes(request.state),
    )
    const latestCopy = input.requests.find((request) => request.kind === 'export' && isExportState(request.state))
    const erase: PersonalDataSelfErase | null = open
        ? {
              requestId: open.id,
              state: open.state as PersonalDataSelfErase['state'],
              holdUntil: open.holdUntil,
              canCancel: input.mayCancel(open),
          }
        : null
    let copy: PersonalDataSelfExport | null = null
    if (latestCopy) {
        const expired =
            latestCopy.state === 'done' &&
            latestCopy.expiresAt !== null &&
            Date.parse(latestCopy.expiresAt) <= now.getTime()
        copy = {
            requestId: latestCopy.id,
            state: expired ? 'expired' : (latestCopy.state as PersonalDataSelfExport['state']),
            expiresAt: latestCopy.expiresAt,
            tooLarge: latestCopy.state === 'blocked' && latestCopy.lastError === 'export.too-large',
        }
    }
    return {
        email: input.email,
        offers: {
            export: input.policy.selfExport && input.hasStorage,
            erase: input.policy.selfErase,
            holdDays: input.policy.holdDays,
        },
        erase,
        export: copy,
    }
}

/**
 * What an operator can do to an erasure in each state: approve a person's own request, pause one before it runs
 * (`requested` or `held`), resume a paused one, and cancel one that has not started erasing. A copy has no operator
 * action: an operator may ask for one (never download it), and the drain does the rest.
 */
const OPERATOR_ACTIONS: Readonly<Record<string, PersonalDataOperatorRow['actions']>> = {
    requested: ['approve', 'pause', 'cancel'],
    held: ['pause', 'cancel'],
    paused: ['resume', 'cancel'],
    blocked: ['cancel'],
}

/** One row of the operators' list. */
export function buildOperatorRow(request: PersonalDataRequest): PersonalDataOperatorRow {
    return {
        requestId: request.id,
        kind: request.kind,
        state: request.state,
        email: request.subjectEmails?.[0] ?? null,
        holdUntil: request.holdUntil,
        pauseReason: request.pauseReason,
        lastError: request.lastError,
        createdAt: request.createdAt,
        actions: request.kind === 'erase' ? (OPERATOR_ACTIONS[request.state] ?? []) : [],
    }
}
