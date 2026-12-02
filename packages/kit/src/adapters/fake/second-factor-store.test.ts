import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'
import { dataDir } from './data-dir'
import { totpCode, totpStep } from '../../core/totp'
import {
    forgetSecondFactor,
    checkProof,
    confirmAuthenticator,
    currentAuthenticatorCode,
    LOCKOUT_MS,
    MAX_FAILED_ATTEMPTS,
    proofCanStart,
    readSecondFactorStore,
    regenerateBackupCodes,
    removeAuthenticator,
    secondFactorStateFor,
    signInChallengeFor,
    startAuthenticator,
} from './second-factor-store'

// The fake identity provider's factor store, in a scratch data dir as fake/auth.test.ts keeps its own.
const tmp = makeTestTmpDir('app-second-factor-store-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

function write(store: unknown): void {
    mkdirSync(dataDir('auth'), { recursive: true })
    writeFileSync(path.join(dataDir('auth'), 'second-factor.json'), JSON.stringify(store))
}
beforeEach(() => write({}))

describe('the fake second-factor store', () => {
    test('is empty, and everyone has nothing, before anything was set up', async () => {
        const { rmSync } = await import('node:fs')
        rmSync(path.join(dataDir('auth'), 'second-factor.json'), { force: true })
        expect(readSecondFactorStore()).toEqual({})
        expect(secondFactorStateFor('anyone')).toEqual({ factors: [], backupCodes: false })
    })

    test('reads what the file holds', () => {
        write({ 'person:a': { secret: 'JBSWY3DPEHPK3PXP', lastStep: 5, backupCodeHashes: ['h1'] } })
        expect(readSecondFactorStore()).toEqual({
            'person:a': { secret: 'JBSWY3DPEHPK3PXP', lastStep: 5, backupCodeHashes: ['h1'] },
        })
    })

    test('says a person has an authenticator exactly when a secret is set', () => {
        write({ a: { secret: 'JBSWY3DPEHPK3PXP' }, b: {}, c: { secret: '' } })
        expect(secondFactorStateFor('a')).toEqual({ factors: ['authenticator'], backupCodes: false })
        expect(secondFactorStateFor('b')).toEqual({ factors: [], backupCodes: false })
        expect(secondFactorStateFor('c')).toEqual({ factors: [], backupCodes: false })
    })

    test('does not count a secret that is still pending confirmation', () => {
        write({ a: { pendingSecret: 'JBSWY3DPEHPK3PXP' } })
        expect(secondFactorStateFor('a')).toEqual({ factors: [], backupCodes: false })
    })

    test('says backup codes while hashes are held, and only behind a factor', () => {
        write({
            withBoth: { secret: 'JBSWY3DPEHPK3PXP', backupCodeHashes: ['h1', 'h2'] },
            used: { secret: 'JBSWY3DPEHPK3PXP', backupCodeHashes: [] },
            codesOnly: { backupCodeHashes: ['h1'] },
        })
        expect(secondFactorStateFor('withBoth')).toEqual({ factors: ['authenticator'], backupCodes: true })
        expect(secondFactorStateFor('used')).toEqual({ factors: ['authenticator'], backupCodes: false })
        // Backup codes alone never count: no factor, so no codes either.
        expect(secondFactorStateFor('codesOnly')).toEqual({ factors: [], backupCodes: false })
    })

    test('is fail-closed on a file that holds something else than it should', () => {
        write({ a: { secret: 7, backupCodeHashes: 'h1' }, b: null, c: { secret: ['x'] } })
        expect(secondFactorStateFor('a')).toEqual({ factors: [], backupCodes: false })
        expect(secondFactorStateFor('b')).toEqual({ factors: [], backupCodes: false })
        expect(secondFactorStateFor('c')).toEqual({ factors: [], backupCodes: false })
    })

    test('refuses a file that is not a map of people, rather than read it as nobody having a factor', () => {
        for (const bad of [null, [], 'x', 7]) {
            write(bad)
            expect(() => readSecondFactorStore()).toThrow(/object keyed by person id/)
            expect(() => secondFactorStateFor('a')).toThrow(/object keyed by person id/)
        }
    })

    test('has nothing for an id that names something on Object.prototype', () => {
        expect(secondFactorStateFor('constructor')).toEqual({ factors: [], backupCodes: false })
        expect(secondFactorStateFor('__proto__')).toEqual({ factors: [], backupCodes: false })
        expect(secondFactorStateFor('toString')).toEqual({ factors: [], backupCodes: false })
    })

    test('answers for each person on their own', () => {
        write({ a: { secret: 'JBSWY3DPEHPK3PXP' } })
        expect(secondFactorStateFor('a').factors).toEqual(['authenticator'])
        expect(secondFactorStateFor('someone-else').factors).toEqual([])
    })
})

/** A fixed instant in the middle of a 30-second step, so the window's steps either side are whole. */
const T0 = 1_700_000_015_000
const STEP_MS = 30_000

/** Sets `person` up at T0 and answers the secret and the backup codes. */
async function enrol(person: string, now = T0): Promise<{ secret: string; backupCodes: string[] }> {
    const started = await startAuthenticator(person, `${person}@example.test`)
    if (started.status !== 'done') throw new Error('start refused')
    const confirmed = await confirmAuthenticator(person, totpCode(started.value.secret, now), now)
    if (confirmed.status !== 'done') throw new Error('confirm refused')
    return { secret: started.value.secret, backupCodes: confirmed.value.backupCodes }
}

describe('setting up an authenticator', () => {
    test('starts with a pending secret and its otpauth URI, which counts for nothing until confirmed', async () => {
        const started = await startAuthenticator('a', 'a@example.test')
        expect(started.status).toBe('done')
        if (started.status !== 'done') return
        expect(started.value.secret).toMatch(/^[A-Z2-7]{32}$/)
        expect(started.value.uri).toContain(`secret=${started.value.secret}`)
        expect(started.value.uri).toContain('a%40example.test')
        expect(secondFactorStateFor('a').factors).toEqual([])
        expect(signInChallengeFor('a')).toBeNull()
    })

    test('a second start replaces the pending secret, so the first one no longer confirms', async () => {
        const first = await startAuthenticator('a', 'a@example.test')
        const second = await startAuthenticator('a', 'a@example.test')
        if (first.status !== 'done' || second.status !== 'done') throw new Error('refused')
        expect(second.value.secret).not.toBe(first.value.secret)
        expect(await confirmAuthenticator('a', totpCode(first.value.secret, T0), T0)).toEqual({
            status: 'refused',
            reason: 'invalid-code',
        })
        expect((await confirmAuthenticator('a', totpCode(second.value.secret, T0), T0)).status).toBe('done')
    })

    test('confirming issues ten backup codes, keeps only salted hashes, and stores no code anywhere', async () => {
        const { secret, backupCodes } = await enrol('a')
        expect(backupCodes).toHaveLength(10)
        expect(secondFactorStateFor('a')).toEqual({ factors: ['authenticator'], backupCodes: true })
        const stored = JSON.stringify(readSecondFactorStore())
        for (const code of backupCodes) expect(stored).not.toContain(code)
        expect(stored).not.toContain('pendingSecret')
        const entry = readSecondFactorStore()['a']!
        expect(entry.secret).toBe(secret)
        expect(entry.lastStep).toBe(totpStep(T0))
        expect(entry.backupCodeHashes).toHaveLength(10)
        expect(entry.backupCodeSalt).toMatch(/^[0-9a-f]{32}$/)
    })

    test('confirming refuses without a pending secret, and a wrong code', async () => {
        expect(await confirmAuthenticator('nobody', '123456', T0)).toEqual({
            status: 'refused',
            reason: 'invalid-code',
        })
        await startAuthenticator('a', 'a@example.test')
        expect(await confirmAuthenticator('a', '000000', T0)).toEqual({ status: 'refused', reason: 'invalid-code' })
    })

    test('starting again once set up is refused: removal comes first', async () => {
        await enrol('a')
        expect(await startAuthenticator('a', 'a@example.test')).toEqual({ status: 'refused', reason: 'failed' })
    })

    test('each change is the given person alone', async () => {
        await enrol('a')
        expect(secondFactorStateFor('b').factors).toEqual([])
        expect(signInChallengeFor('b')).toBeNull()
        expect(Object.keys(readSecondFactorStore())).toEqual(['a'])
    })
})

describe('checking a code (checkProof)', () => {
    test('takes the next step code once, and refuses it again: no replay at or before the last step', async () => {
        const { secret } = await enrol('a')
        // The setup's own code was T0's step: it is spent.
        expect(await checkProof('a', { code: totpCode(secret, T0) }, T0)).toEqual({ ok: false, reason: 'invalid-code' })
        // The step before it, still inside the window, is below the floor.
        expect(await checkProof('a', { code: totpCode(secret, T0 - STEP_MS) }, T0)).toEqual({
            ok: false,
            reason: 'invalid-code',
        })
        const next = totpCode(secret, T0 + STEP_MS)
        expect(await checkProof('a', { code: next }, T0)).toEqual({ ok: true })
        expect(readSecondFactorStore()['a']!.lastStep).toBe(totpStep(T0) + 1)
        expect(await checkProof('a', { code: next }, T0 + STEP_MS)).toEqual({ ok: false, reason: 'invalid-code' })
    })

    test('a backup code works once, by its shape or by its kind, typed in any case or grouping', async () => {
        const { backupCodes } = await enrol('a')
        const [first, second] = backupCodes as [string, string]
        const typed = `${first.slice(0, 5).toUpperCase()}-${first.slice(5)}`
        expect(await checkProof('a', { code: typed }, T0)).toEqual({ ok: true })
        expect(await checkProof('a', { code: first }, T0)).toEqual({ ok: false, reason: 'invalid-code' })
        expect(await checkProof('a', { code: second, kind: 'backup' }, T0)).toEqual({ ok: true })
        expect(readSecondFactorStore()['a']!.backupCodeHashes).toHaveLength(8)
    })

    test('a six-digit code said to be a backup code is checked as one, and fails', async () => {
        const { secret } = await enrol('a')
        expect(await checkProof('a', { code: totpCode(secret, T0 + STEP_MS), kind: 'backup' }, T0)).toEqual({
            ok: false,
            reason: 'invalid-code',
        })
    })

    test('offers backup codes at sign-in while any are left, and the authenticator alone after the last', async () => {
        const { backupCodes } = await enrol('a')
        expect(signInChallengeFor('a')).toEqual({ factors: ['authenticator', 'backup'] })
        for (const code of backupCodes) expect(await checkProof('a', { code }, T0)).toEqual({ ok: true })
        expect(signInChallengeFor('a')).toEqual({ factors: ['authenticator'] })
        expect(secondFactorStateFor('a')).toEqual({ factors: ['authenticator'], backupCodes: false })
    })

    test('refuses a person with no authenticator', async () => {
        expect(await checkProof('nobody', { code: '123456' }, T0)).toEqual({ ok: false, reason: 'failed' })
    })

    test('takes one code once when several checks of it run at the same time', async () => {
        // Under the attempt limit: the checks that lose the race are wrong codes, and count.
        const tries = MAX_FAILED_ATTEMPTS - 1
        const { secret } = await enrol('a')
        const code = totpCode(secret, T0 + STEP_MS)
        const results = await Promise.all(Array.from({ length: tries }, () => checkProof('a', { code }, T0)))
        expect(results.filter((result) => result.ok)).toHaveLength(1)

        const { backupCodes } = await enrol('b')
        const backup = await Promise.all(
            Array.from({ length: tries }, () => checkProof('b', { code: backupCodes[0]! }, T0)),
        )
        expect(backup.filter((result) => result.ok)).toHaveLength(1)
    })
})

describe('the attempt limit', () => {
    test(`locks a person out for ${LOCKOUT_MS / 60_000} minutes after ${MAX_FAILED_ATTEMPTS} wrong codes, right ones included`, async () => {
        const { secret } = await enrol('a')
        for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) {
            expect(await checkProof('a', { code: '000000' }, T0)).toEqual({ ok: false, reason: 'invalid-code' })
        }
        const right = totpCode(secret, T0 + STEP_MS)
        expect(await checkProof('a', { code: right }, T0)).toEqual({ ok: false, reason: 'too-many-attempts' })
        expect(proofCanStart('a', T0)).toBe('too-many-attempts')
        // A locked-out try is not counted and moves nothing: the right code still works once the time is up.
        const after = T0 + LOCKOUT_MS
        expect(proofCanStart('a', after)).toBeNull()
        expect(await checkProof('a', { code: totpCode(secret, after) }, after)).toEqual({ ok: true })
    })

    test('counts wrong codes in a row only: a right one starts the count again', async () => {
        const { secret } = await enrol('a')
        for (let i = 0; i < MAX_FAILED_ATTEMPTS - 1; i++) await checkProof('a', { code: '000000' }, T0)
        expect(await checkProof('a', { code: totpCode(secret, T0 + STEP_MS) }, T0)).toEqual({ ok: true })
        for (let i = 0; i < MAX_FAILED_ATTEMPTS - 1; i++) {
            expect(await checkProof('a', { code: 'wrong-backup' }, T0)).toEqual({ ok: false, reason: 'invalid-code' })
        }
        expect(proofCanStart('a', T0)).toBeNull()
    })

    test('limits confirming a setup the same way', async () => {
        const started = await startAuthenticator('a', 'a@example.test')
        if (started.status !== 'done') throw new Error('refused')
        for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) await confirmAuthenticator('a', '000000', T0)
        expect(await confirmAuthenticator('a', totpCode(started.value.secret, T0), T0)).toEqual({
            status: 'refused',
            reason: 'too-many-attempts',
        })
    })
})

describe('removing and renewing', () => {
    test('removal takes a proof, then clears the secret and every backup code, so a new setup never takes the old codes', async () => {
        const { secret, backupCodes } = await enrol('a')
        expect(await removeAuthenticator('a', { code: '000000' }, T0)).toEqual({
            status: 'refused',
            reason: 'invalid-code',
        })
        expect(secondFactorStateFor('a').factors).toEqual(['authenticator'])
        expect(await removeAuthenticator('a', { code: totpCode(secret, T0 + STEP_MS) }, T0)).toEqual({
            status: 'done',
            value: undefined,
        })
        expect(readSecondFactorStore()['a']).toBeUndefined()
        expect(signInChallengeFor('a')).toBeNull()

        const later = T0 + 10 * STEP_MS
        await enrol('a', later)
        // Wrong codes count towards the lockout, so the old set is tried below the limit, then all of it.
        for (const code of backupCodes.slice(0, MAX_FAILED_ATTEMPTS - 1)) {
            expect(await checkProof('a', { code }, later)).toEqual({ ok: false, reason: 'invalid-code' })
        }
        for (const code of backupCodes) expect((await checkProof('a', { code }, later)).ok).toBe(false)
    })

    test('removal and renewal refuse a person with nothing set up', async () => {
        expect(await removeAuthenticator('nobody', { code: '123456' }, T0)).toEqual({
            status: 'refused',
            reason: 'failed',
        })
        expect(await regenerateBackupCodes('nobody', { code: '123456' }, T0)).toEqual({
            status: 'refused',
            reason: 'failed',
        })
        expect(proofCanStart('nobody', T0)).toBe('failed')
    })

    test('renewal takes a proof and replaces the whole set: no old code works after it', async () => {
        const { backupCodes } = await enrol('a')
        const [proof, ...rest] = backupCodes as [string, ...string[]]
        const renewed = await regenerateBackupCodes('a', { code: proof }, T0)
        if (renewed.status !== 'done') throw new Error('refused')
        expect(renewed.value.backupCodes).toHaveLength(10)
        // A right code first, then the old set below the lockout's limit, then all of it.
        expect(await checkProof('a', { code: renewed.value.backupCodes[0]! }, T0)).toEqual({ ok: true })
        for (const code of rest.slice(0, MAX_FAILED_ATTEMPTS - 1)) {
            expect(await checkProof('a', { code }, T0)).toEqual({ ok: false, reason: 'invalid-code' })
        }
        for (const code of rest) expect((await checkProof('a', { code }, T0)).ok).toBe(false)
    })
})

describe('forgetting a person (forgetSecondFactor)', () => {
    test("drops the person's whole entry, factor, codes and lockout, and leaves everyone else's", async () => {
        await enrol('a')
        await enrol('b')
        await forgetSecondFactor('a')
        expect(Object.hasOwn(readSecondFactorStore(), 'a')).toBe(false)
        expect(secondFactorStateFor('a')).toEqual({ factors: [], backupCodes: false })
        expect(signInChallengeFor('a')).toBeNull()
        expect(secondFactorStateFor('b').factors).toEqual(['authenticator'])
    })

    test('writes nothing for a person the store does not name', async () => {
        write({ b: { secret: 'JBSWY3DPEHPK3PXP' } })
        await forgetSecondFactor('nobody')
        expect(readSecondFactorStore()).toEqual({ b: { secret: 'JBSWY3DPEHPK3PXP' } })
    })
})

describe('the People tab readout (currentAuthenticatorCode)', () => {
    test('is the code the store takes now: the current step, or the next one once the current was used', async () => {
        const { secret } = await enrol('a')
        // The setup used T0's step.
        expect(currentAuthenticatorCode('a', T0)).toBe(totpCode(secret, T0 + STEP_MS))
        expect(await checkProof('a', { code: currentAuthenticatorCode('a', T0)! }, T0)).toEqual({ ok: true })
        // Both steps in reach are spent.
        expect(currentAuthenticatorCode('a', T0)).toBeNull()
        expect(currentAuthenticatorCode('a', T0 + 2 * STEP_MS)).toBe(totpCode(secret, T0 + 2 * STEP_MS))
        expect(currentAuthenticatorCode('nobody', T0)).toBeNull()
    })
})

describe('a store holding garbage stays fail-closed', () => {
    const SECRET = 'JBSWY3DPEHPK3PXP'

    test('a secret of any value, or an entry that is not an object, is asked for a code at sign-in, and takes none', async () => {
        write({
            number: { secret: 7 },
            empty: { secret: '' },
            notBase32: { secret: 'not base32!' },
            nul: null,
            text: 'x',
        })
        for (const person of ['number', 'empty', 'notBase32', 'nul', 'text']) {
            expect(signInChallengeFor(person)).not.toBeNull()
            const result = await checkProof(person, { code: '123456' }, T0)
            expect(result.ok).toBe(false)
        }
        // And none of them can start a new setup over what is there.
        expect(await startAuthenticator('nul', 'x@example.test')).toEqual({ status: 'refused', reason: 'failed' })
        expect(await startAuthenticator('number', 'x@example.test')).toEqual({ status: 'refused', reason: 'failed' })
    })

    test('a replay floor that is not an integer takes no authenticator code', async () => {
        write({ a: { secret: SECRET, lastStep: 'x', backupCodeSalt: 's', backupCodeHashes: ['0'.repeat(64)] } })
        expect(signInChallengeFor('a')).toEqual({ factors: ['authenticator'] })
        expect(await checkProof('a', { code: totpCode(SECRET, T0) }, T0)).toEqual({ ok: false, reason: 'failed' })
        expect(currentAuthenticatorCode('a', T0)).toBeNull()
    })

    test('a backup code is refused, and not offered, while the authenticator behind it cannot be read', async () => {
        const { createHash } = await import('node:crypto')
        const hash = createHash('sha256').update('salt:abcdefghjk').digest('hex')
        write({ a: { secret: 123, backupCodeSalt: 'salt', backupCodeHashes: [hash] } })
        expect(signInChallengeFor('a')).toEqual({ factors: ['authenticator'] })
        expect(await checkProof('a', { code: 'abcde-fghjk' }, T0)).toEqual({ ok: false, reason: 'failed' })
        expect(await removeAuthenticator('a', { code: 'abcde-fghjk' }, T0)).toEqual({
            status: 'refused',
            reason: 'failed',
        })
        // And the same well-formed hash is taken once the secret is readable: the refusal above is the secret's.
        write({ a: { secret: SECRET, backupCodeSalt: 'salt', backupCodeHashes: [hash] } })
        expect(await checkProof('a', { code: 'abcde-fghjk' }, T0)).toEqual({ ok: true })
    })

    test('a count or a lockout that is not a number locks the person out', async () => {
        write({ a: { secret: SECRET, failedAttempts: 'x' }, b: { secret: SECRET, lockedUntil: 'never' } })
        expect(await checkProof('a', { code: totpCode(SECRET, T0) }, T0)).toEqual({
            ok: false,
            reason: 'too-many-attempts',
        })
        expect(await checkProof('b', { code: totpCode(SECRET, T0) }, T0)).toEqual({
            ok: false,
            reason: 'too-many-attempts',
        })
    })

    test('hashes or a salt of the wrong shape take no backup code, and offer none', async () => {
        write({
            a: { secret: SECRET, backupCodeSalt: 's', backupCodeHashes: 'abc' },
            b: { secret: SECRET, backupCodeHashes: ['0'.repeat(64)] },
            c: { secret: SECRET, backupCodeSalt: 's', backupCodeHashes: [7] },
        })
        for (const person of ['a', 'b', 'c']) {
            expect(signInChallengeFor(person)).toEqual({ factors: ['authenticator'] })
            expect(await checkProof(person, { code: 'abcde-fghjk' }, T0)).toEqual({ ok: false, reason: 'invalid-code' })
        }
    })

    test('a person id that names an Object.prototype member is a person like any other', async () => {
        await enrol('__proto__')
        expect(Object.hasOwn(readSecondFactorStore(), '__proto__')).toBe(true)
        expect(signInChallengeFor('__proto__')).not.toBeNull()
        expect(signInChallengeFor('constructor')).toBeNull()
    })
})
