import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { secondFactorState } from '../../core/second-factor'
import enFramework from '../../i18n/messages/en.json'
import type { SecondFactorOutcome, SecondFactorProof } from '../../ports/second-factor'

/**
 * The real security screen's client with Clerk replaced: a fake user (`createTOTP`, `verifyTOTP`, `disableTOTP`,
 * `createBackupCode`, `reload`), a fake session's verification (`startVerification` and the two attempts), and a fake
 * `useReverification` that asks before running a call Clerk marks as needing a fresh check. The secret, the codes and
 * the password are made up. Never run against a real Clerk instance (cutover row `auth-dev`).
 */

/** Clerk's API error, as `isClerkAPIResponseError` recognises it. */
class ApiError extends Error {
    readonly status: number
    readonly errors: { code: string }[]
    constructor(status: number, errors: { code: string }[]) {
        super(errors.map((entry) => entry.code).join(', '))
        this.status = status
        this.errors = errors
    }
}
const apiError = (code: string, status = 422) => new ApiError(status, [{ code }])

vi.mock('@clerk/nextjs/errors', () => ({
    isClerkAPIResponseError: (error: unknown) => error instanceof ApiError,
}))

type Level = 'first_factor' | 'second_factor' | 'multi_factor'
type Status = 'needs_first_factor' | 'needs_second_factor' | 'complete'

const SECRET = 'FAKEFAKEFAKEFAKE'
const URI = `otpauth://totp/Example:ada%40example.test?secret=${SECRET}&issuer=Example`
const GOOD_CODE = '123456'
const GOOD_BACKUP = 'abcdefghjk'
const GOOD_PASSWORD = 'correct horse'
const NEW_CODES = ['newcode001', 'newcode002']
const ENROL_CODES = ['enrolcode1', 'enrolcode2']

/** Which Clerk calls want a fresh check before they run, and at which level; consumed as each is asked for. */
let asks: Partial<Record<'createTOTP' | 'verifyTOTP' | 'disableTOTP' | 'createBackupCode', Level[]>> = {}
class NeedsCheck extends Error {
    readonly level: Level | undefined
    constructor(level: Level | undefined) {
        super('reverification')
        this.level = level
    }
}
function wantsCheck(call: keyof typeof asks): void {
    const level = asks[call]?.shift()
    if (level) throw new NeedsCheck(level)
}

const user = {
    totpEnabled: false as unknown,
    backupCodeEnabled: false as unknown,
    phoneNumbers: [] as unknown,
    pendingSecret: false,
    createTOTP: vi.fn(async () => {
        wantsCheck('createTOTP')
        user.pendingSecret = true
        return { secret: SECRET, uri: URI } as { secret?: string; uri?: string }
    }),
    verifyTOTP: vi.fn(async ({ code }: { code: string }) => {
        wantsCheck('verifyTOTP')
        if (code !== GOOD_CODE) throw apiError('form_code_incorrect')
        const hadCodes = user.backupCodeEnabled === true
        user.totpEnabled = true
        user.backupCodeEnabled = true
        // Clerk's finding: codes come back only to a person who held none.
        return { verified: true as unknown, ...(hadCodes ? {} : { backupCodes: ENROL_CODES }) }
    }),
    disableTOTP: vi.fn(async () => {
        wantsCheck('disableTOTP')
        user.totpEnabled = false
        return { object: 'totp', deleted: true as unknown }
    }),
    createBackupCode: vi.fn(async () => {
        wantsCheck('createBackupCode')
        user.backupCodeEnabled = true
        return { codes: NEW_CODES as unknown }
    }),
    reload: vi.fn(async () => user),
}

/** The session's verification: the level it was started at and where it stands. */
const session = {
    current: null as null | { level: Level; status: Status },
    secondFactors: ['totp', 'backup_code'] as string[],
    firstFactors: ['password'] as string[],
    startVerification: vi.fn(async ({ level }: { level: Level }) => {
        session.current = { level, status: level === 'second_factor' ? 'needs_second_factor' : 'needs_first_factor' }
        return verification()
    }),
    attemptFirstFactorVerification: vi.fn(async ({ password }: { strategy: string; password: string }) => {
        if (password !== GOOD_PASSWORD) throw apiError('form_password_incorrect')
        session.current!.status = session.current!.level === 'multi_factor' ? 'needs_second_factor' : 'complete'
        return verification()
    }),
    attemptSecondFactorVerification: vi.fn(async ({ strategy, code }: { strategy: string; code: string }) => {
        const good = strategy === 'backup_code' ? GOOD_BACKUP : GOOD_CODE
        if (code !== good) throw apiError('form_code_incorrect')
        session.current!.status = 'complete'
        return verification()
    }),
}
function verification() {
    return {
        status: session.current!.status,
        level: session.current!.level,
        supportedFirstFactors: session.firstFactors.map((strategy) => ({ strategy })),
        supportedSecondFactors: session.secondFactors.map((strategy) => ({ strategy })),
    }
}

/** `useReverification` as Clerk runs it with `onNeedsReverification`: ask, then retry on `complete`, reject on `cancel`. */
const reverification = { complete: vi.fn(), cancel: vi.fn() }
async function runReverified<T>(
    call: () => Promise<T>,
    listen: (params: { level: Level | undefined; complete: () => void; cancel: () => void }) => void,
): Promise<T> {
    for (;;) {
        try {
            return await call()
        } catch (error) {
            if (!(error instanceof NeedsCheck)) throw error
            const retry = await new Promise<boolean>((resolve) =>
                listen({
                    level: error.level,
                    complete: () => {
                        reverification.complete()
                        resolve(true)
                    },
                    cancel: () => {
                        reverification.cancel()
                        resolve(false)
                    },
                }),
            )
            if (!retry) throw new Error('reverification cancelled', { cause: error })
        }
    }
}

let signedIn = true
async function client() {
    const { realClient } = await import('./security-form')
    return realClient({
        user: () => (signedIn ? (user as never) : null),
        session: () => (signedIn ? (session as never) : null),
        run: runReverified as never,
    })
}

beforeEach(() => {
    asks = {}
    signedIn = true
    user.totpEnabled = false
    user.backupCodeEnabled = false
    user.phoneNumbers = []
    user.pendingSecret = false
    session.current = null
    session.secondFactors = ['totp', 'backup_code']
    session.firstFactors = ['password']
    for (const fn of [
        user.createTOTP,
        user.verifyTOTP,
        user.disableTOTP,
        user.createBackupCode,
        user.reload,
        session.startVerification,
        session.attemptFirstFactorVerification,
        session.attemptSecondFactorVerification,
        reverification.complete,
        reverification.cancel,
    ])
        fn.mockClear()
})

type Confirming<T> = Extract<SecondFactorOutcome<T>, { status: 'confirm' }>
function confirming<T>(outcome: SecondFactorOutcome<T>): Confirming<T> {
    expect(outcome.status).toBe('confirm')
    return outcome as Confirming<T>
}

describe('reading the state', () => {
    it("reads Clerk's user again, counting only a literal true, and a phone reserved for second factor", async () => {
        const c = await client()
        expect(await c.read()).toEqual({ factors: [], backupCodes: false })
        user.totpEnabled = true
        user.backupCodeEnabled = true
        user.phoneNumbers = [{ reservedForSecondFactor: false }, { reservedForSecondFactor: true }]
        expect(await c.read()).toEqual({ factors: ['authenticator', 'phone'], backupCodes: true })
        user.totpEnabled = 'true'
        user.phoneNumbers = null
        user.backupCodeEnabled = 1
        expect(await c.read()).toEqual({ factors: [], backupCodes: false })
        expect(user.reload).toHaveBeenCalledTimes(3)
    })

    it('throws when nobody is signed in, which the screen shows as a read that failed', async () => {
        signedIn = false
        await expect((await client()).read()).rejects.toThrow()
    })
})

describe('setting up an authenticator', () => {
    it('gives the secret and its URI, then the codes Clerk issues with a first enrolment', async () => {
        const c = await client()
        expect(await c.startAuthenticator()).toEqual({ status: 'done', value: { secret: SECRET, uri: URI } })
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'done', value: { backupCodes: ENROL_CODES } })
        expect(user.verifyTOTP).toHaveBeenCalledWith({ code: GOOD_CODE })
        expect(user.createBackupCode).not.toHaveBeenCalled()
        expect(user.reload).toHaveBeenCalled()
    })

    it('replaces codes the person already held (kept through a removal) with a new set, at once', async () => {
        user.backupCodeEnabled = true
        const c = await client()
        await c.startAuthenticator()
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'done', value: { backupCodes: NEW_CODES } })
        expect(user.createBackupCode).toHaveBeenCalledTimes(1)
    })

    it('asks for a code from the new app when Clerk wants a fresh check before replacing the kept codes', async () => {
        user.backupCodeEnabled = true
        asks.createBackupCode = ['second_factor']
        const c = await client()
        await c.startAuthenticator()
        const step = confirming(await c.confirmAuthenticator(GOOD_CODE))
        expect(step.needs).toEqual(['code'])
        expect(user.createBackupCode).toHaveBeenCalledTimes(1) // asked, not yet done
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: { backupCodes: NEW_CODES } })
        expect(session.startVerification).toHaveBeenCalledWith({ level: 'second_factor' })
        expect(reverification.complete).toHaveBeenCalledTimes(1)
        expect(user.createBackupCode).toHaveBeenCalledTimes(2)
    })

    it('finishes replacing the kept codes on the next try without checking the code again, if replacing failed', async () => {
        user.backupCodeEnabled = true
        user.createBackupCode.mockRejectedValueOnce(new Error('network down'))
        const c = await client()
        await c.startAuthenticator()
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'failed' })
        expect(await c.confirmAuthenticator('000000')).toEqual({ status: 'done', value: { backupCodes: NEW_CODES } })
        expect(user.verifyTOTP).toHaveBeenCalledTimes(1)
    })

    it('refuses a wrong code as invalid-code, and Clerk counting too many tries as too-many-attempts', async () => {
        const c = await client()
        await c.startAuthenticator()
        expect(await c.confirmAuthenticator('000000')).toEqual({ status: 'refused', reason: 'invalid-code' })
        user.verifyTOTP.mockRejectedValueOnce(apiError('too_many_requests', 429))
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'too-many-attempts' })
        user.verifyTOTP.mockRejectedValueOnce(apiError('user_locked', 403))
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'too-many-attempts' })
        user.verifyTOTP.mockRejectedValueOnce(apiError('something_else'))
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'failed' })
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'done', value: { backupCodes: ENROL_CODES } })
    })

    it('fails a call Clerk answered without doing it (no secret, an unverified answer)', async () => {
        const c = await client()
        user.createTOTP.mockResolvedValueOnce({})
        expect(await c.startAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        user.verifyTOTP.mockResolvedValueOnce({ verified: undefined })
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'failed' })
    })

    it('fails, without throwing, a Clerk call that throws, and a person who is not signed in', async () => {
        const c = await client()
        user.createTOTP.mockRejectedValueOnce(new Error('network down'))
        expect(await c.startAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        signedIn = false
        expect(await c.startAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'failed' })
        expect(await c.removeAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        expect(await c.regenerateBackupCodes()).toEqual({ status: 'refused', reason: 'failed' })
    })
})

describe('removing the authenticator and replacing the backup codes always ask first', () => {
    beforeEach(() => {
        user.totpEnabled = true
        user.backupCodeEnabled = true
    })

    it('removal starts a fresh second-factor check and changes nothing until it passes', async () => {
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        expect(step.needs).toEqual(['code'])
        expect(session.startVerification).toHaveBeenCalledWith({ level: 'second_factor' })
        expect(user.disableTOTP).not.toHaveBeenCalled()
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
        expect(session.attemptSecondFactorVerification).toHaveBeenCalledWith({ strategy: 'totp', code: GOOD_CODE })
        expect(user.disableTOTP).toHaveBeenCalledTimes(1)
    })

    it('replacing the codes starts the same check, and takes a backup code as the proof', async () => {
        const c = await client()
        const step = confirming(await c.regenerateBackupCodes())
        expect(step.needs).toEqual(['code'])
        expect(user.createBackupCode).not.toHaveBeenCalled()
        expect(await step.confirm({ code: GOOD_BACKUP, kind: 'backup' })).toEqual({
            status: 'done',
            value: { backupCodes: NEW_CODES },
        })
        expect(session.attemptSecondFactorVerification).toHaveBeenCalledWith({
            strategy: 'backup_code',
            code: GOOD_BACKUP,
        })
    })

    it('takes the same confirm again after a wrong code, until the right one', async () => {
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        expect(await step.confirm({ code: '000000' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(await step.confirm({ code: '111111' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(user.disableTOTP).not.toHaveBeenCalled()
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
        // One verification for all three tries: a wrong code does not start another.
        expect(session.startVerification).toHaveBeenCalledTimes(1)
    })

    it('says too-many-attempts when Clerk does, and starts a new verification on the next try', async () => {
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        session.attemptSecondFactorVerification.mockRejectedValueOnce(apiError('too_many_requests', 429))
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'too-many-attempts' })
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
        expect(session.startVerification).toHaveBeenCalledTimes(2)
    })

    it('runs the change again on a later try when the change itself failed after the check passed', async () => {
        const c = await client()
        user.disableTOTP.mockRejectedValueOnce(new Error('network down'))
        const step = confirming(await c.removeAuthenticator())
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
        expect(await step.confirm({ code: 'ignored' })).toEqual({ status: 'done', value: undefined })
        expect(session.attemptSecondFactorVerification).toHaveBeenCalledTimes(1)
        expect(user.disableTOTP).toHaveBeenCalledTimes(2)
    })

    it('fails a removal Clerk answered without doing (the user read again still has the authenticator)', async () => {
        const c = await client()
        user.disableTOTP.mockResolvedValueOnce({ object: 'totp', deleted: true })
        const step = confirming(await c.removeAuthenticator())
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
    })

    it('fails a check Clerk answered without moving, never counting it as passed', async () => {
        const c = await client()
        session.attemptSecondFactorVerification.mockImplementationOnce(async () => verification())
        const step = confirming(await c.removeAuthenticator())
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.disableTOTP).not.toHaveBeenCalled()
    })

    it('refuses to start when Clerk offers no way this screen can answer, or the check cannot start', async () => {
        const c = await client()
        session.secondFactors = ['phone_code', 'passkey']
        expect(await c.removeAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        session.secondFactors = ['totp']
        session.startVerification.mockRejectedValueOnce(apiError('too_many_requests', 429))
        expect(await c.regenerateBackupCodes()).toEqual({ status: 'refused', reason: 'too-many-attempts' })
        session.startVerification.mockImplementationOnce(async ({ level }) => {
            session.current = { level, status: 'complete' }
            return verification()
        })
        // A check that is somehow already complete cannot be asked for anything: fail closed.
        expect(await c.removeAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.disableTOTP).not.toHaveBeenCalled()
        expect(user.createBackupCode).not.toHaveBeenCalled()
    })

    it('answers failed after cancel, and never makes the change', async () => {
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        step.cancel()
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.disableTOTP).not.toHaveBeenCalled()
    })
})

describe("Clerk's reverification becomes the screen's confirm step, never Clerk's own UI", () => {
    beforeEach(() => {
        user.totpEnabled = true
        user.backupCodeEnabled = true
    })

    it.each([
        ['first_factor', ['password'], { password: GOOD_PASSWORD }],
        ['second_factor', ['code'], { code: GOOD_CODE }],
        ['multi_factor', ['password', 'code'], { password: GOOD_PASSWORD, code: GOOD_CODE }],
    ] as const)('maps %s to needs %j and completes it with that proof', async (level, needs, proof) => {
        const c = await client()
        asks.disableTOTP = [level]
        const first = confirming(await c.removeAuthenticator())
        const second = confirming(await first.confirm({ code: GOOD_CODE }))
        expect(second.needs).toEqual(needs)
        expect(session.startVerification).toHaveBeenLastCalledWith({ level })
        expect(await second.confirm(proof as SecondFactorProof)).toEqual({ status: 'done', value: undefined })
        expect(reverification.complete).toHaveBeenCalledTimes(1)
        expect(reverification.cancel).not.toHaveBeenCalled()
    })

    it('asks for the code next when a multi-factor check took only the password', async () => {
        const c = await client()
        asks.createTOTP = ['multi_factor']
        user.totpEnabled = false
        const step = confirming(await c.startAuthenticator())
        const next = confirming(await step.confirm({ password: GOOD_PASSWORD }))
        expect(next.needs).toEqual(['code'])
        expect(await next.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: { secret: SECRET, uri: URI } })
    })

    it('refuses a wrong password as invalid-code and takes the same confirm again', async () => {
        const c = await client()
        asks.createTOTP = ['first_factor']
        const step = confirming(await c.startAuthenticator())
        expect(await step.confirm({ password: 'wrong' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(reverification.complete).not.toHaveBeenCalled()
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({
            status: 'done',
            value: { secret: SECRET, uri: URI },
        })
    })

    it("cancelling the step cancels Clerk's reverification, and the call is not made", async () => {
        const c = await client()
        asks.createTOTP = ['second_factor']
        const step = confirming(await c.startAuthenticator())
        step.cancel()
        expect(reverification.cancel).toHaveBeenCalledTimes(1)
        expect(user.pendingSecret).toBe(false)
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
    })

    it('cancels and fails a level it does not know, and a check it cannot answer, rather than show anything', async () => {
        const c = await client()
        // Clerk asks with no level at all.
        user.createTOTP.mockImplementationOnce(async () => {
            throw new NeedsCheck(undefined)
        })
        expect(await c.startAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        expect(reverification.cancel).toHaveBeenCalledTimes(1)
        session.firstFactors = ['email_code']
        asks.createTOTP = ['first_factor']
        expect(await c.startAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        expect(reverification.cancel).toHaveBeenCalledTimes(2)
    })

    it('runs the whole call again when its confirm is called after Clerk already retried it and it failed', async () => {
        const c = await client()
        user.createTOTP
            .mockImplementationOnce(async () => {
                throw new NeedsCheck('second_factor')
            })
            .mockImplementationOnce(async () => ({}))
        const step = confirming(await c.startAuthenticator())
        // Clerk retried the call and it came back with nothing: a failure the person may try again from the step.
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: { secret: SECRET, uri: URI } })
        expect(reverification.complete).toHaveBeenCalledTimes(1)
    })
})

describe('RealSecurityScreen and RealUserMenu', () => {
    const hooks = {
        reverificationOptions: [] as unknown[],
    }
    let root: Root
    let container: HTMLElement

    beforeEach(() => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        hooks.reverificationOptions = []
        vi.resetModules()
        vi.doMock('@clerk/nextjs', () => ({
            useUser: () => ({ isLoaded: true, isSignedIn: true, user }),
            useSession: () => ({ isLoaded: true, isSignedIn: true, session }),
            useReverification: (fetcher: (call: () => Promise<unknown>) => Promise<unknown>, options: unknown) => {
                hooks.reverificationOptions.push(options)
                return (call: () => Promise<unknown>) => fetcher(call)
            },
            useClerk: () => ({ signOut: vi.fn() }),
            useAuth: () => ({ isLoaded: true, sessionId: 'sess_1' }),
        }))
        container = document.createElement('div')
        document.body.append(container)
        root = createRoot(container)
    })
    afterEach(() => {
        act(() => root.unmount())
        container.remove()
        vi.doUnmock('@clerk/nextjs')
        vi.unstubAllGlobals()
    })

    const button = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
    const click = (id: string) => act(async () => button(id)!.click())

    it("renders the kit's screen, routes every reverification to its own step, and removes after the proof", async () => {
        user.totpEnabled = true
        user.backupCodeEnabled = true
        const { RealSecurityScreen } = await import('./security-form')
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={enFramework}>
                    <MantineProvider>
                        <RealSecurityScreen
                            initial={secondFactorState({ authenticator: true, phone: false, backupCodes: true })}
                        />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        expect(container.querySelector('[data-testid="security-screen"]')).not.toBeNull()
        // Clerk is always handed `onNeedsReverification`, which is what keeps its own modal shut.
        expect(hooks.reverificationOptions.length).toBeGreaterThan(0)
        for (const options of hooks.reverificationOptions)
            expect(typeof (options as { onNeedsReverification?: unknown }).onNeedsReverification).toBe('function')

        await click('security-remove')
        await click('security-remove-confirm')
        expect(container.querySelector('[data-testid="confirm-identity"]')).not.toBeNull()
        expect(user.disableTOTP).not.toHaveBeenCalled()
        const field = container.querySelector<HTMLInputElement>('[data-testid="confirm-identity-code"]')!
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, GOOD_CODE)
            field.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await click('confirm-identity-submit')
        expect(user.disableTOTP).toHaveBeenCalledTimes(1)
        expect(container.querySelector('[data-testid="security-authenticator-status"]')?.textContent).toBe(
            enFramework.auth.securityAuthenticatorOff,
        )
    })

    it("offers the menu's security entry only with a securityHref, and goes there", async () => {
        const assign = vi.fn()
        vi.stubGlobal('location', { ...window.location, assign })
        const { RealUserMenu } = await import('./user-menu')
        const menuUser = { name: 'Ada Lane', email: 'ada@example.test' }
        const render = (securityHref?: string) =>
            act(async () => {
                root.render(
                    <NextIntlClientProvider locale="en" messages={enFramework}>
                        <MantineProvider>
                            <RealUserMenu
                                user={menuUser as never}
                                signedOutHref="/en/signin"
                                {...(securityHref ? { securityHref } : {})}
                            />
                        </MantineProvider>
                    </NextIntlClientProvider>,
                )
            })
        const open = async () => {
            const trigger = container.querySelector<HTMLButtonElement>('button')!
            await act(async () => trigger.click())
        }
        await render()
        await open()
        expect(document.querySelector('[data-testid="menu-security"]')).toBeNull()
        await render('/en/security')
        await open()
        const entry = document.querySelector<HTMLElement>('[data-testid="menu-security"]')
        expect(entry).not.toBeNull()
        await act(async () => entry!.click())
        expect(assign).toHaveBeenCalledWith('/en/security')
    })
})
