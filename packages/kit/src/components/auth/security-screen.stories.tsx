import { useEffect, useState } from 'react'
import { secondFactorState, type SecondFactorState } from '../../core/second-factor'
import type {
    AuthenticatorKey,
    SecondFactorChallenge,
    SecondFactorClient,
    SecondFactorOutcome,
} from '../../ports/second-factor'
import { AuthenticatorSetup } from './authenticator-setup'
import { BackupCodesPanel } from './backup-codes-panel'
import { ConfirmIdentityStep } from './confirm-identity-step'
import { SecurityScreen } from './security-screen'

/** Made up, and belonging to no account: the stories' secret and codes. */
const KEY: AuthenticatorKey = {
    secret: 'FAKEFAKEFAKE2345',
    uri: 'otpauth://totp/Example:ada.keeper%40example.test?secret=FAKEFAKEFAKE2345&issuer=Example',
}
const CODES = ['fakea23bc4', 'fakeb34cd5', 'fakec45de6', 'faked56ef7', 'fakee67fg8', 'fakef78gh9']
/** The one code every story accepts, as proof and as the app's code. */
const ACCEPTED = '123456'

const NONE = secondFactorState({ authenticator: false, phone: false, backupCodes: false })
const APP = secondFactorState({ authenticator: true, phone: false, backupCodes: true })
const PHONE = secondFactorState({ authenticator: false, phone: true, backupCodes: true })

/**
 * A client in memory that accepts `123456` and asks for it before removing, renewing or a step-up (`onVerified` hears
 * a step-up taken). It keeps no one's secret.
 */
function memoryClient(start: SecondFactorState, onVerified: () => void = () => {}): SecondFactorClient {
    let state = start
    const asked = <T,>(then: () => T): SecondFactorChallenge<T> => ({
        status: 'confirm',
        needs: ['code'],
        confirm: async (proof): Promise<SecondFactorOutcome<T>> =>
            proof.code === ACCEPTED ? { status: 'done', value: then() } : { status: 'refused', reason: 'invalid-code' },
        cancel: () => {},
    })
    return {
        read: async () => state,
        startAuthenticator: async () => ({ status: 'done', value: KEY }),
        confirmAuthenticator: async (code) => {
            if (code !== ACCEPTED) return { status: 'refused', reason: 'invalid-code' }
            state = secondFactorState({
                authenticator: true,
                phone: state.factors.includes('phone'),
                backupCodes: true,
            })
            return { status: 'done', value: { backupCodes: CODES } }
        },
        removeAuthenticator: async () =>
            asked(() => {
                state = secondFactorState({
                    authenticator: false,
                    phone: state.factors.includes('phone'),
                    backupCodes: state.backupCodes && state.factors.includes('phone'),
                })
            }),
        regenerateBackupCodes: async () => asked(() => ({ backupCodes: CODES })),
        verify: async () => asked(onVerified),
    }
}

function Screen({ initial }: { initial: SecondFactorState }) {
    const [client] = useState(() => memoryClient(initial))
    return <SecurityScreen client={client} initial={initial} />
}

/** Nothing set up: one way in. Set up takes the code 123456. */
export const NothingSetUp = () => <Screen initial={NONE} />

/** An app and backup codes on file. Removing and getting new codes ask for 123456 first. */
export const AuthenticatorSetUp = () => <Screen initial={APP} />

/** A text message the provider reports, managed elsewhere: no action on it here. */
export const PhoneManagedElsewhere = () => <Screen initial={PHONE} />

const noop = () => {}

/**
 * A session that lacks a required second factor. The story stands in for the server: once a code is taken it counts the
 * session, so the screen offers Continue. `passed` starts it there.
 */
function Pending({ initial, passed = false }: { initial: SecondFactorState; passed?: boolean }) {
    const [story] = useState(() => {
        const taken = { verified: false }
        return { taken, client: memoryClient(initial, () => void (taken.verified = true)) }
    })
    const [pending, setPending] = useState(true)
    // The page read again from a server that counts the session, a moment after it opened.
    useEffect(() => {
        if (!passed) return
        const timer = setTimeout(() => setPending(false), 0)
        return () => clearTimeout(timer)
    }, [passed])
    return (
        <SecurityScreen
            client={story.client}
            initial={initial}
            onChanged={() => {
                if (story.taken.verified) setPending(false)
            }}
            pending={pending ? { returnTo: '#', signInAgain: async () => false } : undefined}
        />
    )
}

/** A session that lacks a required second factor, with nothing set up: set one up, or sign out. */
export const RequiredNothingSetUp = () => <Pending initial={NONE} />

/** The same with an app set up that this session has not used: give a code (123456) to continue, or sign in again. */
export const RequiredSignInAgain = () => <Pending initial={APP} />

/** The same with a phone alone, which the screen cannot ask a code of: sign in again to finish. */
export const RequiredPhoneOnly = () => <Pending initial={PHONE} />

/** Once the server counts the session: Continue to where the person was going. */
export const RequiredContinue = () => <Pending initial={APP} passed />

/** A signed-in person on a page outside the app's header: the way back to the app. */
export const BackToTheApp = () => {
    const [client] = useState(() => memoryClient(APP))
    return <SecurityScreen client={client} initial={APP} homeHref="#" />
}

/** The QR code, the secret in groups of four and the code field. */
export const Setup = () => (
    <AuthenticatorSetup secretKey={KEY} error={null} busy={false} onConfirm={async () => {}} onCancel={noop} />
)

/** A wrong code: the step stays, with the secret still shown. */
export const SetupWrongCode = () => (
    <AuthenticatorSetup secretKey={KEY} error="invalid-code" busy={false} onConfirm={async () => {}} onCancel={noop} />
)

/** Locked out after too many wrong codes. */
export const SetupTooManyAttempts = () => (
    <AuthenticatorSetup
        secretKey={KEY}
        error="too-many-attempts"
        busy={false}
        onConfirm={async () => {}}
        onCancel={noop}
    />
)

/** The codes, shown once: Done waits for the tick. */
export const BackupCodes = () => <BackupCodesPanel codes={CODES} onDone={noop} />

/** Asked for a password and a code, with a switch to a backup code. */
export const ConfirmPasswordAndCode = () => (
    <ConfirmIdentityStep
        needs={['password', 'code']}
        error={null}
        busy={false}
        onSubmit={async () => {}}
        onCancel={noop}
    />
)

/** Asked for a code only, which was refused. */
export const ConfirmCodeRefused = () => (
    <ConfirmIdentityStep needs={['code']} error="invalid-code" busy={false} onSubmit={async () => {}} onCancel={noop} />
)

/** Locked out of trying. */
export const ConfirmTooManyAttempts = () => (
    <ConfirmIdentityStep
        needs={['code']}
        error="too-many-attempts"
        busy={false}
        onSubmit={async () => {}}
        onCancel={noop}
    />
)
