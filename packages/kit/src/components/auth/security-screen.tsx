'use client'

import { Button, Card, Container, Group, Stack, Text, Title } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { useEffect, useRef, useState } from 'react'
import { hasSecondFactor, NO_SECOND_FACTOR, secondFactorState, type SecondFactorState } from '../../core/second-factor'
import type {
    AuthenticatorKey,
    SecondFactorChallenge,
    SecondFactorClient,
    SecondFactorOutcome,
    SecondFactorProof,
} from '../../ports/second-factor'
import { AuthenticatorSetup, type SetupError } from './authenticator-setup'
import { BackupCodesPanel } from './backup-codes-panel'
import { ConfirmIdentityStep, type ConfirmIdentityError } from './confirm-identity-step'

type Refusal = Extract<SecondFactorOutcome<never>, { status: 'refused' }>['reason']

type View =
    | { name: 'overview' }
    | { name: 'setup'; key: AuthenticatorKey; error: SetupError | null }
    /** The person is asked to prove it is them. `submit` carries the client's own continuation on. */
    | {
          name: 'confirm'
          id: number
          needs: readonly ('password' | 'code')[]
          error: ConfirmIdentityError | null
          submit: (proof: SecondFactorProof) => Promise<void>
          cancel: () => void
      }
    | { name: 'remove' }
    /** New backup codes, shown once. They live here and nowhere else, and are dropped when the person is done. */
    | { name: 'codes'; codes: readonly string[] }

/** What the overview says after a change or a refusal. */
type Notice = 'removed' | Refusal | null

/** A client call that rejects is a call that failed: the screen never lets a rejection out. */
async function attempt<T>(call: () => Promise<T>): Promise<T | { status: 'refused'; reason: 'failed' }> {
    try {
        return await call()
    } catch {
        return { status: 'refused', reason: 'failed' }
    }
}

/** Ends a challenge without letting a client's own failure to drop it get in the way. */
function dropChallenge(outcome: { cancel(): void }) {
    try {
        outcome.cancel()
    } catch {
        // The client has nothing more to tell us: the step is left either way.
    }
}

/** Whether two states say the same: the same factors, in order, and the same answer on backup codes. */
const sameState = (a: SecondFactorState, b: SecondFactorState) =>
    a.backupCodes === b.backupCodes &&
    a.factors.length === b.factors.length &&
    a.factors.every((f, i) => f === b.factors[i])

/** What the screen shows after a change it knows the result of, until the client has been read again. */
const withAuthenticator = (state: SecondFactorState, authenticator: boolean) =>
    secondFactorState({
        authenticator,
        phone: state.factors.includes('phone'),
        // Backup codes go with the last factor, and an app just set up comes with a set.
        backupCodes: authenticator || state.backupCodes,
    })

/**
 * The person's own second factor: whether an authenticator app and backup codes are set up, and the ways to change
 * them: set up an app (a QR code, its secret, a code that proves the app has it, then backup codes shown once),
 * remove it, and replace the backup codes. It is vendor-free: everything it does goes through `client`, and it
 * decides nothing about proof. When the client asks the person to prove it is them (`confirm`), the screen shows
 * `ConfirmIdentityStep` for what it `needs` and calls `confirm(proof)` with what they typed, and only that: it never
 * answers a challenge by itself, never calls `confirm` twice at once, and cancels a challenge it is leaving or that
 * arrives after it has been left.
 *
 * `initial` is the state when the screen opens (pass the signed-in user's `secondFactor`). Left out, as it is for a user
 * whose auth adapter does not say, the screen opens on no factor, the reading `hasSecondFactor` gives an absent field
 * (SSSB's own adapters always set it). After every change the screen reads the client again. `onChanged` is
 * called once a change is complete: for new backup codes that is when the person is done with them, never while they
 * are on screen, so a caller that refreshes its page in answer cannot take them away unseen.
 *
 * The backup codes are held in this component's state while they are shown and dropped when the person presses Done
 * (or leaves). They are never put in a URL, a log, storage or an attribute.
 */
export function SecurityScreen({
    client,
    initial,
    onChanged,
}: {
    client: SecondFactorClient
    initial?: SecondFactorState | undefined
    onChanged?: () => void
}) {
    const t = useTranslations('auth')
    const [state, setState] = useState(initial ?? NO_SECOND_FACTOR)
    const [view, setView] = useState<View>({ name: 'overview' })
    const [busy, setBusy] = useState(false)
    const [notice, setNotice] = useState<Notice>(null)
    const [readFailed, setReadFailed] = useState(false)
    const root = useRef<HTMLDivElement>(null)
    /** One thing at a time: a second press while a call is out does nothing, whatever React has rendered yet. */
    const locked = useRef(false)
    const alive = useRef(true)
    /** The challenge being shown, so leaving the screen cancels it. */
    const pending = useRef<(() => void) | null>(null)
    const confirmCount = useRef(0)

    useEffect(() => {
        alive.current = true
        return () => {
            alive.current = false
            if (pending.current) dropChallenge({ cancel: pending.current })
            pending.current = null
        }
    }, [])

    // A new view takes focus to its heading, so a screen reader hears the change and the pressed button's loss is not
    // the end of the keyboard's place. The setup and confirm steps focus their own first field.
    const shown = useRef(view.name)
    useEffect(() => {
        if (shown.current === view.name) return
        shown.current = view.name
        if (view.name === 'setup' || view.name === 'confirm') return
        root.current?.querySelector<HTMLElement>('[data-view-heading]')?.focus()
    }, [view.name])

    /** Reads can overlap (a change, then Try again): only the newest one's answer is shown. */
    const reads = useRef(0)
    /** The state on screen, for comparing with a read. */
    const shownState = useRef(state)
    useEffect(() => {
        shownState.current = state
    }, [state])
    /** The state read, when it was read and is the newest read's answer; `null` otherwise. */
    async function refresh(): Promise<SecondFactorState | null> {
        const read = ++reads.current
        const next = await attempt(() => client.read())
        if (!alive.current || read !== reads.current) return null
        if ('status' in next) {
            setReadFailed(true)
            return null
        }
        setReadFailed(false)
        setState(next)
        return next
    }

    /**
     * Carries an outcome on. `done` and a refusal on the first answer go to `then`; a `confirm` shows the step, whose
     * every answer comes back here: done goes to `then`, another `confirm` is a new step, and a refusal stays on the
     * step with its reason (the person tries again or cancels). A `confirm` asking for anything but a password and a
     * code, or arriving after the screen was left, is cancelled and never shown (`then.refused('failed')` while the
     * screen is still here).
     */
    function settle<T>(
        outcome: SecondFactorOutcome<T> | SecondFactorChallenge<T>,
        then: { done: (value: T) => void | Promise<void>; refused: (reason: Refusal) => void },
    ) {
        if (outcome.status === 'confirm') {
            // A challenge that names nothing this screen can ask for cannot be answered: fail closed.
            const known =
                outcome.needs.length > 0 && outcome.needs.every((need) => need === 'password' || need === 'code')
            if (!alive.current || !known) {
                dropChallenge(outcome)
                pending.current = null
                if (alive.current) then.refused('failed')
                return
            }
        }
        if (!alive.current) return
        if (outcome.status === 'done') {
            pending.current = null
            void then.done(outcome.value)
        } else if (outcome.status === 'refused') {
            pending.current = null
            then.refused(outcome.reason)
        } else {
            const id = ++confirmCount.current
            const cancel = () => dropChallenge(outcome)
            pending.current = cancel
            setView({
                name: 'confirm',
                id,
                needs: outcome.needs,
                error: null,
                cancel: () => {
                    pending.current = null
                    cancel()
                    setView({ name: 'overview' })
                    // What the call that asked behind this step did before it asked (a set-up whose code was taken and
                    // whose backup codes then wanted a proof) shows now, not at the next reload, and the caller hears of
                    // it when the state is not what it was.
                    const before = shownState.current
                    void refresh().then((next) => {
                        if (next && alive.current && !sameState(before, next)) onChanged?.()
                    })
                },
                submit: async (proof) => {
                    if (locked.current) return
                    locked.current = true
                    setBusy(true)
                    const next = await attempt(() => outcome.confirm(proof))
                    locked.current = false
                    setBusy(false)
                    if (!alive.current) {
                        // The person left while it was out: a further challenge is dropped, never left open.
                        if (next.status === 'confirm') dropChallenge(next)
                        return
                    }
                    if (next.status === 'refused') {
                        setView((current) =>
                            current.name === 'confirm' && current.id === id
                                ? { ...current, error: next.reason }
                                : current,
                        )
                    } else {
                        // Only a challenge it cannot show comes back here as a refusal, and the step it came from is spent.
                        settle(next, {
                            done: then.done,
                            refused: (reason) => {
                                setView({ name: 'overview' })
                                setNotice(reason)
                            },
                        })
                    }
                },
            })
        }
    }

    /** Runs a call the person started, with the overview's buttons held until it has answered. */
    async function run<T>(
        call: () => Promise<SecondFactorOutcome<T> | SecondFactorChallenge<T>>,
        then: { done: (value: T) => void | Promise<void>; refused?: (reason: Refusal) => void },
    ) {
        if (locked.current) return
        locked.current = true
        setBusy(true)
        setNotice(null)
        const outcome = await attempt(call)
        locked.current = false
        setBusy(false)
        settle(outcome, {
            done: then.done,
            refused:
                then.refused ??
                ((reason) => {
                    setView({ name: 'overview' })
                    setNotice(reason)
                }),
        })
    }

    /** A change is complete: read the state again, and tell the caller. */
    async function changed() {
        await refresh()
        if (alive.current) onChanged?.()
    }

    const showCodes = (value: { backupCodes: readonly string[] }) => {
        setView({ name: 'codes', codes: value.backupCodes })
        // The state behind the codes is read now; the caller hears of it once they are dropped.
        setState((current) => withAuthenticator(current, true))
        void refresh()
    }

    function startSetup() {
        void run(() => client.startAuthenticator(), {
            done: (key) => setView({ name: 'setup', key, error: null }),
        })
    }

    function confirmSetup(code: string): Promise<void> {
        if (locked.current) return Promise.resolve()
        locked.current = true
        setBusy(true)
        return (async () => {
            const outcome = await attempt(() => client.confirmAuthenticator(code))
            locked.current = false
            setBusy(false)
            if (!alive.current) {
                if (outcome.status === 'confirm') dropChallenge(outcome)
                return
            }
            if (outcome.status === 'refused') {
                setView((current) => (current.name === 'setup' ? { ...current, error: outcome.reason } : current))
            } else {
                settle(outcome, {
                    done: showCodes,
                    refused: (reason) =>
                        setView((current) => (current.name === 'setup' ? { ...current, error: reason } : current)),
                })
            }
        })()
    }

    function removeAuthenticator() {
        void run(() => client.removeAuthenticator(), {
            done: async () => {
                setView({ name: 'overview' })
                setNotice('removed')
                setState((current) => withAuthenticator(current, false))
                await changed()
            },
        })
    }

    function newBackupCodes() {
        void run(() => client.regenerateBackupCodes(), { done: showCodes })
    }

    function codesDone() {
        // The codes are dropped before anything else happens: from here on nothing in the page holds them.
        setView({ name: 'overview' })
        if (alive.current) onChanged?.()
    }

    const hasAuthenticator = state.factors.includes('authenticator')
    const hasPhone = state.factors.includes('phone')
    const hasFactor = hasSecondFactor({ secondFactor: state })

    return (
        <Container component="main" size="sm" py="xl" ref={root} data-testid="security-screen">
            <Stack gap="lg">
                {view.name === 'overview' ? (
                    <Title order={1} tabIndex={-1} data-view-heading>
                        {t('securityTitle')}
                    </Title>
                ) : (
                    <Title order={1}>{t('securityTitle')}</Title>
                )}
                {/* Always mounted, so a screen reader hears the text arrive: a region inserted already filled is not read. */}
                <Text role="status" size="sm" c="gray.7" data-testid="security-notice">
                    {view.name === 'overview' && notice === 'removed' ? t('securityRemoved') : null}
                </Text>
                <Card withBorder padding="lg" radius="md">
                    {view.name === 'overview' ? (
                        <Stack>
                            <Group justify="space-between" wrap="wrap" gap="sm">
                                <div>
                                    <Text fw={500}>{t('securityAuthenticatorLabel')}</Text>
                                    <Text size="sm" c="gray.7" data-testid="security-authenticator-status">
                                        {t(hasAuthenticator ? 'securityAuthenticatorOn' : 'securityAuthenticatorOff')}
                                    </Text>
                                </div>
                                {hasAuthenticator ? (
                                    <Button
                                        variant="default"
                                        disabled={busy}
                                        onClick={() => setView({ name: 'remove' })}
                                        data-testid="security-remove"
                                    >
                                        {t('securityRemove')}
                                    </Button>
                                ) : (
                                    <Button loading={busy} onClick={startSetup} data-testid="security-set-up">
                                        {t('securitySetUp')}
                                    </Button>
                                )}
                            </Group>
                            {hasPhone ? (
                                <div>
                                    <Text fw={500}>{t('securityPhoneLabel')}</Text>
                                    <Text size="sm" c="gray.7" data-testid="security-phone-status">
                                        {t('securityPhoneOn')}
                                    </Text>
                                </div>
                            ) : null}
                            {hasFactor ? (
                                <Group justify="space-between" wrap="wrap" gap="sm">
                                    <div>
                                        <Text fw={500}>{t('securityBackupLabel')}</Text>
                                        <Text size="sm" c="gray.7" data-testid="security-backup-status">
                                            {t(state.backupCodes ? 'securityBackupOn' : 'securityBackupOff')}
                                        </Text>
                                    </div>
                                    {hasAuthenticator ? (
                                        <Button
                                            variant="default"
                                            disabled={busy}
                                            onClick={newBackupCodes}
                                            data-testid="security-new-codes"
                                        >
                                            {t('securityNewBackupCodes')}
                                        </Button>
                                    ) : null}
                                </Group>
                            ) : null}
                            {notice !== null && notice !== 'removed' ? (
                                <Text c="red.8" role="alert" data-testid="security-error">
                                    {t(
                                        notice === 'too-many-attempts'
                                            ? 'securityTooManyAttempts'
                                            : 'securityActionFailed',
                                    )}
                                </Text>
                            ) : null}
                            {readFailed ? (
                                <>
                                    <Text c="red.8" role="alert" data-testid="security-read-error">
                                        {t('securityReadError')}
                                    </Text>
                                    <Button
                                        variant="default"
                                        onClick={() => void refresh()}
                                        style={{ alignSelf: 'start' }}
                                        data-testid="security-retry"
                                    >
                                        {t('securityRetry')}
                                    </Button>
                                </>
                            ) : null}
                        </Stack>
                    ) : null}
                    {view.name === 'setup' ? (
                        <AuthenticatorSetup
                            secretKey={view.key}
                            error={view.error}
                            busy={busy}
                            onConfirm={confirmSetup}
                            onCancel={() => setView({ name: 'overview' })}
                        />
                    ) : null}
                    {view.name === 'confirm' ? (
                        <ConfirmIdentityStep
                            // A new challenge is a new step: its fields start empty and take focus again.
                            key={view.id}
                            needs={view.needs}
                            error={view.error}
                            busy={busy}
                            onSubmit={view.submit}
                            onCancel={view.cancel}
                        />
                    ) : null}
                    {view.name === 'remove' ? (
                        <Stack>
                            <Title order={2} size="h3" tabIndex={-1} data-view-heading>
                                {t('securityRemoveTitle')}
                            </Title>
                            <Text size="sm" data-testid="security-remove-body">
                                {t(hasPhone ? 'securityRemoveBodyKeep' : 'securityRemoveBodyLast')}
                            </Text>
                            <Button
                                color="red.8"
                                loading={busy}
                                onClick={removeAuthenticator}
                                data-testid="security-remove-confirm"
                            >
                                {t('securityRemoveConfirm')}
                            </Button>
                            <Button
                                variant="subtle"
                                disabled={busy}
                                onClick={() => setView({ name: 'overview' })}
                                data-testid="security-cancel"
                            >
                                {t('securityCancel')}
                            </Button>
                        </Stack>
                    ) : null}
                    {view.name === 'codes' ? <BackupCodesPanel codes={view.codes} onDone={codesDone} /> : null}
                </Card>
            </Stack>
        </Container>
    )
}
