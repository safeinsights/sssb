import type { Transaction } from 'kysely'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { family } from './family'
import {
    lockPersonForTokens,
    PERSONAL_TOKEN_LOCK_WAIT_MS,
    personalTokenLockKey,
    personalTokenLockTimedOut,
} from './personal-token-lock'
import type { DB } from './schema'

/**
 * The person's lock as a mint or an approval takes it (safeinsights/sssb#1143): bounded, by default, at ten seconds, and
 * a wait that ran out read from the error each driver throws. The wait itself is the contract proof's
 * (`proveLockWaitBound`, ./personal-tokens-proofs.ts), on `pg` and on the RDS Data API's emulator.
 */

afterEach(() => {
    vi.restoreAllMocks()
})

const trx = {} as Transaction<DB>

describe('lockPersonForTokens', () => {
    it("takes the person's lock with the idle bound and a ten-second wait, unless told another", async () => {
        const lockKey = vi.spyOn(family, 'lockKey').mockResolvedValue(undefined)
        await lockPersonForTokens(trx, 'AAAAAAAA-0000-4000-8000-000000000001', 'fixture-crew')
        await lockPersonForTokens(trx, 'aaaaaaaa-0000-4000-8000-000000000001', 'fixture-crew', 400)
        const key = personalTokenLockKey('aaaaaaaa-0000-4000-8000-000000000001', 'fixture-crew')
        expect(PERSONAL_TOKEN_LOCK_WAIT_MS).toBe(10_000)
        expect(lockKey.mock.calls).toEqual([
            [trx, key, { waitMs: 10_000 }],
            [trx, key, { waitMs: 400 }],
        ])
    })
})

describe('family.lockKey with a wait bound', () => {
    it.each([0, -1, 1.5, Number.NaN])('refuses a wait of %s, before it asks the database anything', async (waitMs) => {
        await expect(family.lockKey(trx, 'k', { waitMs })).rejects.toThrow(/waitMs/)
    })

    it('refuses a wait bound without the idle bound', async () => {
        await expect(family.lockKey(trx, 'k', { waitMs: 10, boundIdle: false })).rejects.toThrow(/idle bound/)
    })
})

describe('personalTokenLockTimedOut', () => {
    const coded = (code: string) => Object.assign(new Error('x'), { code })

    it('is a wait that ran out, SQLSTATE 55P03, on the error each driver throws', () => {
        expect(personalTokenLockTimedOut(coded('55P03'))).toBe(true)
        expect(personalTokenLockTimedOut(coded('40P01'))).toBe(false)
        expect(personalTokenLockTimedOut(new Error('canceling statement due to lock timeout'))).toBe(false)
        expect(personalTokenLockTimedOut({ code: '55P03' })).toBe(false)
    })

    it('reads no cause: an error whose cause says 55P03 is not one', () => {
        expect(personalTokenLockTimedOut(new Error('wrapped', { cause: coded('55P03') }))).toBe(false)
    })
})
