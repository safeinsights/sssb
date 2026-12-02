'use client'

import { useReverification, useSession, useUser } from '@clerk/nextjs'
import { isClerkAPIResponseError } from '@clerk/nextjs/errors'
import { useEffect, useMemo, useRef } from 'react'
import { SecurityScreen } from '../../components/auth/security-screen'
import { secondFactorState, type SecondFactorState } from '../../core/second-factor'
import type {
    AuthenticatorKey,
    ProofNeeded,
    SecondFactorChallenge,
    SecondFactorClient,
    SecondFactorOutcome,
    SecondFactorProof,
} from '../../ports/second-factor'

/**
 * The security screen in real mode: `@sssb/kit/components/auth/security-screen` over a `SecondFactorClient` built from
 * Clerk's client (`useUser`, `useSession`, `useReverification`), acting on the signed-in person's own Clerk user and
 * nobody else's. Clerk's own UI never opens: every time Clerk wants the person to prove it is them, the screen's own
 * confirm step asks.
 *
 * - **State** is the Clerk user's `totpEnabled`, a phone number reserved for second factor, and `backupCodeEnabled`,
 *   each only when exactly `true`, through `secondFactorState`.
 * - **Setting up** is `user.createTOTP()` (the secret and its `otpauth://` URI) and then `user.verifyTOTP({ code })`.
 *   Clerk hands back backup codes from `verifyTOTP` only to a person who has none, so a person who already holds codes
 *   (a set Clerk kept through an earlier removal) gets a new set at once from `user.createBackupCode()`: codes issued
 *   before a removal never work after a new enrolment. That call goes through the same reverification as the others,
 *   so Clerk may ask for a code from the new app first.
 * - **Removing** the authenticator and **replacing** the backup codes always begin with a fresh check the screen asks
 *   for (`SecondFactorChallenge`): `session.startVerification({ level: 'second_factor' })`, answered with a code from
 *   the app or a backup code, and only then `user.disableTOTP()` / `user.createBackupCode()`. A session alone never
 *   removes a factor or renews the codes, however recently it signed in.
 * - **Clerk's reverification** (`useReverification`'s `onNeedsReverification`) becomes a further `confirm`: its level
 *   says what is asked for (`first_factor` a password, `second_factor` a code, `multi_factor` both), the proof is tried
 *   on a verification this adapter starts at that level, and then Clerk's `complete()` retries the call; cancelling the
 *   step calls Clerk's `cancel()`.
 *
 * Every `confirm` takes repeated calls until it succeeds or is cancelled: after a wrong code the screen stays on the
 * step and calls the same one again. A Clerk call that answers without moving what it should have (clerk-js drops a
 * failed request where it takes the browser to be offline) is a failure, never a success: each change is checked on
 * what Clerk answered and on the user read again (`user.reload()`). Nothing here logs a code, a password or a secret.
 *
 * Limits: a check is answered with a password or a code from the app or a backup code. An account Clerk would check
 * only another way (an emailed code, a passkey) is refused (`failed`), never shown Clerk's own modal.
 *
 * AUTHORED — CUTOVER (`auth-dev`): never run against a real Clerk instance. Lives in packages/kit/src/adapters because
 * it imports the vendor SDK; mount it under `RealAuthProviders`, which provides Clerk's hooks.
 */
export function RealSecurityScreen({ initial, onChanged }: { initial: SecondFactorState; onChanged?: () => void }) {
    const { user } = useUser()
    const { session } = useSession()
    /** The newest user and session, read when a call is made rather than when the client was built. */
    const latest = useRef<{ user: ClerkUser | null; session: ClerkSession | null }>({ user: null, session: null })
    useEffect(() => {
        latest.current = { user: user ?? null, session: session ?? null }
    }, [user, session])

    /** Where Clerk's request for reverification goes: the run that is waiting for it, or nobody. */
    const asked = useRef<((params: NeedsReverification) => void) | null>(null)
    const reverify = useReverification((call: () => Promise<unknown>) => call(), {
        onNeedsReverification: (params) => {
            const listener = asked.current
            // Nobody is waiting (the run already ended): drop it, so Clerk neither retries the call nor shows its own UI.
            if (listener) listener(params)
            else params.cancel()
        },
    })

    const run = useRef(reverify)
    useEffect(() => {
        run.current = reverify
    }, [reverify])

    // One client for the screen's whole life (it remembers codes still owed from a set-up), built once the component
    // has mounted; its calls read the newest user, session and reverification above. A call before then is a failure.
    const impl = useRef<SecondFactorClient | null>(null)
    useEffect(() => {
        impl.current ??= realClient({
            user: () => latest.current.user,
            session: () => latest.current.session,
            run: (call, listen) => {
                asked.current = listen
                return run.current(call) as Promise<never>
            },
        })
    }, [])
    const client = useMemo<SecondFactorClient>(() => {
        const ready = () => {
            if (!impl.current) throw new Error('the security screen is not ready')
            return impl.current
        }
        return {
            read: () => ready().read(),
            startAuthenticator: () => ready().startAuthenticator(),
            confirmAuthenticator: (code) => ready().confirmAuthenticator(code),
            removeAuthenticator: () => ready().removeAuthenticator(),
            regenerateBackupCodes: () => ready().regenerateBackupCodes(),
        }
    }, [])

    return <SecurityScreen client={client} initial={initial} {...(onChanged ? { onChanged } : {})} />
}

type ClerkUser = NonNullable<ReturnType<typeof useUser>['user']>
type ClerkSession = NonNullable<ReturnType<typeof useSession>['session']>
type Verification = Awaited<ReturnType<ClerkSession['startVerification']>>
type Level = 'first_factor' | 'second_factor' | 'multi_factor'
type Refusal = Extract<SecondFactorOutcome<never>, { status: 'refused' }>['reason']
type Refused = { status: 'refused'; reason: Refusal }
type Confirm<T> = Extract<SecondFactorOutcome<T>, { status: 'confirm' }>

/** What `useReverification` hands `onNeedsReverification`. */
export interface NeedsReverification {
    level: Level | undefined
    complete: () => void
    cancel: () => void
}

/** What the client needs from the component: Clerk's current user and session, and a call run through reverification. */
export interface ClerkAccess {
    user: () => ClerkUser | null
    session: () => ClerkSession | null
    /**
     * Runs `call` through `useReverification`. When Clerk wants the person to prove it is them, `listen` is told (and the
     * returned promise waits until Clerk is told `complete` or `cancel`).
     */
    run: <T>(call: () => Promise<T>, listen: (params: NeedsReverification) => void) => Promise<T>
}

const refused = (reason: Refusal): Refused => ({ status: 'refused', reason })

/** A code or a password Clerk did not take. */
const WRONG_PROOF = new Set(['form_code_incorrect', 'form_password_incorrect'])
/** Clerk refusing because there have been too many tries. */
const TOO_MANY = new Set(['user_locked', 'too_many_requests'])

/** What a Clerk error means to the person: a wrong code or password, too many tries, or anything else. */
function refusalFor(error: unknown): Refusal {
    if (!isClerkAPIResponseError(error)) return 'failed'
    const codes = error.errors.map((entry) => entry.code)
    if (error.status === 429 || codes.some((code) => TOO_MANY.has(code))) return 'too-many-attempts'
    if (codes.some((code) => WRONG_PROOF.has(code))) return 'invalid-code'
    return 'failed'
}

/** The second factors the person has, from Clerk's user: only a literal `true` counts. */
function stateOf(user: ClerkUser): SecondFactorState {
    const phones: unknown = user.phoneNumbers
    return secondFactorState({
        authenticator: user.totpEnabled === true,
        phone:
            Array.isArray(phones) &&
            phones.some(
                (phone: { reservedForSecondFactor?: unknown } | null) => phone?.reservedForSecondFactor === true,
            ),
        backupCodes: user.backupCodeEnabled === true,
    })
}

/** A non-empty list of non-empty strings, or null: what Clerk must have answered for a set of codes to count. */
function codesFrom(value: unknown): string[] | null {
    if (!Array.isArray(value) || value.length === 0) return null
    return value.every((code) => typeof code === 'string' && code !== '') ? (value as string[]) : null
}

/** Reads the user again, for what is shown next; a read that fails changes nothing that was already done. */
async function reloaded(user: ClerkUser): Promise<ClerkUser | null> {
    try {
        return await user.reload()
    } catch {
        return null
    }
}

/**
 * What a verification still needs, in the screen's terms, or null when it is one this adapter cannot answer (it is
 * already complete, or Clerk offers no password or no authenticator or backup code for the step it is on). At the
 * first step of a `multi_factor` check both are asked for at once.
 */
function needsOf(verification: Verification): readonly ProofNeeded[] | null {
    const first = verification.supportedFirstFactors ?? []
    const second = verification.supportedSecondFactors ?? []
    const takesPassword = first.some((factor) => factor.strategy === 'password')
    const takesCode = second.some((factor) => factor.strategy === 'totp' || factor.strategy === 'backup_code')
    switch (verification.status) {
        case 'needs_first_factor':
            if (!takesPassword) return null
            if (verification.level !== 'multi_factor') return ['password']
            return takesCode ? ['password', 'code'] : null
        case 'needs_second_factor':
            return takesCode ? ['code'] : null
        default:
            return null
    }
}

/**
 * A fresh check of the person on Clerk's session, at `level`, carried through as many tries as it takes. `attempt`
 * answers `complete`, the next step's needs (a password was taken and Clerk now wants a code), or a refusal; after a
 * refusal that is not a wrong proof the next try starts a new verification, since Clerk may have ended the old one.
 */
function sessionCheck(access: ClerkAccess, level: Level) {
    let current: Verification | null = null

    async function start(): Promise<Verification> {
        const session = access.session()
        if (!session) throw new Error('no session')
        current = await session.startVerification({ level })
        return current
    }

    return {
        start,
        async attempt(
            proof: SecondFactorProof,
        ): Promise<{ status: 'complete' } | { status: 'needs'; needs: readonly ProofNeeded[] } | Refused> {
            const session = access.session()
            if (!session) return refused('failed')
            try {
                let verification = current ?? (await start())
                if (verification.status === 'needs_first_factor') {
                    if (!proof.password) return refused('failed')
                    const before = verification.status
                    verification = current = await session.attemptFirstFactorVerification({
                        strategy: 'password',
                        password: proof.password,
                    })
                    // A wrong password throws; one that answers without moving the check was never taken.
                    if (verification.status === before) return refused('failed')
                }
                if (verification.status === 'needs_second_factor') {
                    if (!proof.code) {
                        const needs = needsOf(verification)
                        return needs ? { status: 'needs', needs } : refused('failed')
                    }
                    verification = current = await session.attemptSecondFactorVerification({
                        strategy: proof.kind === 'backup' ? 'backup_code' : 'totp',
                        code: proof.code,
                    })
                }
                return verification.status === 'complete' ? { status: 'complete' } : refused('failed')
            } catch (error) {
                const reason = refusalFor(error)
                if (reason !== 'invalid-code') current = null
                return refused(reason)
            }
        },
    }
}

/**
 * The step that asks for `needs`, checks the proof with `check`, and then runs `then`. It takes repeated calls: a wrong
 * proof is tried again on the same check, and once the check has passed a later call runs `then` again without asking
 * Clerk for a new one (`then` failed, say, and the person tries once more). After `cancel` it answers `failed`.
 */
function confirmStep<T>(
    needs: readonly ProofNeeded[],
    check: ReturnType<typeof sessionCheck>,
    then: () => Promise<SecondFactorOutcome<T>>,
    onCancel: () => void = () => {},
): Confirm<T> {
    let passed = false
    let cancelled = false
    return {
        status: 'confirm',
        needs,
        async confirm(proof) {
            if (cancelled) return refused('failed')
            if (!passed) {
                const result = await check.attempt(proof)
                if (result.status === 'refused') return result
                if (result.status === 'needs') return confirmStep(result.needs, check, then, onCancel)
                passed = true
            }
            return then()
        },
        cancel() {
            if (cancelled) return
            cancelled = true
            onCancel()
        },
    }
}

/**
 * Runs `call` through Clerk's reverification and hands its value to `finish`. If Clerk asks the person to prove it is
 * them, the answer is a `confirm` instead: the proof is checked at the level Clerk named, then Clerk's `complete()`
 * retries the call, whose answer (or a further request) comes back from that `confirm`. Cancelling it calls Clerk's
 * `cancel()`. A `confirm` called again after its call was already retried runs the whole thing again from the start.
 */
function reverified<T, R>(
    access: ClerkAccess,
    call: () => Promise<T>,
    finish: (value: T) => Promise<SecondFactorOutcome<R>>,
): Promise<SecondFactorOutcome<R>> {
    type Event =
        { kind: 'value'; value: T } | { kind: 'error'; error: unknown } | { kind: 'asked'; params: NeedsReverification }
    const queued: Event[] = []
    let waiting: ((event: Event) => void) | null = null
    const push = (event: Event) => {
        if (waiting) {
            const deliver = waiting
            waiting = null
            deliver(event)
        } else {
            queued.push(event)
        }
    }
    const next = () => new Promise<Event>((resolve) => (queued.length ? resolve(queued.shift()!) : (waiting = resolve)))

    access
        .run(call, (params) => push({ kind: 'asked', params }))
        .then(
            (value) => push({ kind: 'value', value }),
            (error: unknown) => push({ kind: 'error', error }),
        )

    async function follow(): Promise<SecondFactorOutcome<R>> {
        const event = await next()
        if (event.kind === 'value') return finish(event.value)
        // Clerk's cancellation of a request this adapter dropped lands here too, as a failure.
        if (event.kind === 'error') return refused(refusalFor(event.error))
        const { params } = event
        const level = params.level
        if (level !== 'first_factor' && level !== 'second_factor' && level !== 'multi_factor') {
            params.cancel()
            return refused('failed')
        }
        const check = sessionCheck(access, level)
        let needs: readonly ProofNeeded[] | null
        try {
            needs = needsOf(await check.start())
        } catch (error) {
            params.cancel()
            return refused(refusalFor(error))
        }
        if (!needs) {
            params.cancel()
            return refused('failed')
        }
        let retried = false
        return confirmStep(
            needs,
            check,
            () => {
                if (retried) return reverified(access, call, finish)
                retried = true
                params.complete()
                return follow()
            },
            () => {
                if (!retried) params.cancel()
            },
        )
    }

    return follow()
}

/** The client over Clerk: see `RealSecurityScreen`. Exported for its tests, which fake Clerk's hooks. */
export function realClient(access: ClerkAccess): SecondFactorClient {
    /**
     * A set-up whose code Clerk took but whose new backup codes are still owed (the person already had codes, and
     * replacing them did not finish): the next confirmation replaces them without checking a code again.
     */
    let owed = false

    const signedIn = () => {
        const user = access.user()
        if (!user) throw new Error('not signed in')
        return user
    }

    /** Replaces the backup codes and answers with the new set, through reverification. */
    function newCodes(user: ClerkUser): Promise<SecondFactorOutcome<{ backupCodes: readonly string[] }>> {
        return reverified(
            access,
            () => user.createBackupCode(),
            async (created) => {
                const codes = codesFrom(created?.codes)
                if (!codes) return refused('failed')
                // Whatever set the person held before is gone now: nothing is owed any more.
                owed = false
                // The codes are the person's only copy: a read that fails afterwards must not lose them.
                await reloaded(user)
                return { status: 'done', value: { backupCodes: codes } }
            },
        )
    }

    /** A change that begins with a fresh second-factor check, whatever the session's age. */
    async function challenge<T>(run: () => Promise<SecondFactorOutcome<T>>): Promise<SecondFactorChallenge<T>> {
        const check = sessionCheck(access, 'second_factor')
        try {
            const needs = needsOf(await check.start())
            return needs ? confirmStep(needs, check, run) : refused('failed')
        } catch (error) {
            return refused(refusalFor(error))
        }
    }

    return {
        async read() {
            const user = signedIn()
            const fresh = await user.reload()
            return stateOf(fresh)
        },

        async startAuthenticator() {
            owed = false
            const user = access.user()
            if (!user) return refused('failed')
            return reverified(
                access,
                () => user.createTOTP(),
                async (totp): Promise<SecondFactorOutcome<AuthenticatorKey>> => {
                    const secret = totp?.secret
                    const uri = totp?.uri
                    if (typeof secret !== 'string' || !secret || typeof uri !== 'string' || !uri)
                        return refused('failed')
                    return { status: 'done', value: { secret, uri } }
                },
            )
        },

        async confirmAuthenticator(code) {
            const user = access.user()
            if (!user) return refused('failed')
            if (owed) return newCodes(user)
            // Read before the code is checked: Clerk's answer says nothing of codes the person already held.
            const hadCodes = user.backupCodeEnabled === true
            return reverified(
                access,
                () => user.verifyTOTP({ code }),
                async (totp) => {
                    if (totp?.verified !== true) return refused('failed')
                    if (!hadCodes) {
                        await reloaded(user)
                        return { status: 'done', value: { backupCodes: codesFrom(totp.backupCodes) ?? [] } }
                    }
                    owed = true
                    return newCodes(user)
                },
            )
        },

        async removeAuthenticator() {
            const user = access.user()
            if (!user) return refused('failed')
            return challenge(() =>
                reverified(
                    access,
                    () => user.disableTOTP(),
                    async (deleted): Promise<SecondFactorOutcome<void>> => {
                        const fresh = await reloaded(user)
                        // The user read again says; without it, Clerk's own answer that the secret is gone.
                        const gone = fresh ? fresh.totpEnabled === false : deleted?.deleted === true
                        return gone ? { status: 'done', value: undefined } : refused('failed')
                    },
                ),
            )
        },

        async regenerateBackupCodes() {
            const user = access.user()
            if (!user) return refused('failed')
            return challenge(() => newCodes(user))
        },
    }
}
