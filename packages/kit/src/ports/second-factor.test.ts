import { describe, expect, it } from 'vitest'
import { NO_SECOND_FACTOR } from '../core/second-factor'
import type { EnrolledFactor, SecondFactorClient, SecondFactorOutcome, SecondFactorState } from './second-factor'

/**
 * The port is types only, so what is pinned here is that its shapes can be implemented and walked as documented: a
 * stand-in client that asks for a code before it removes anything, and a caller that follows the `confirm` outcome to
 * its end. A change to a shape breaks this file's compile before it breaks an implementation.
 */
function standIn(): SecondFactorClient {
    let state: SecondFactorState = NO_SECOND_FACTOR
    const factors: EnrolledFactor[] = []
    return {
        async read() {
            return state
        },
        async startAuthenticator() {
            return {
                status: 'done',
                value: { secret: 'JBSWY3DPEHPK3PXP', uri: 'otpauth://totp/x:y?secret=JBSWY3DPEHPK3PXP' },
            }
        },
        async confirmAuthenticator(code) {
            if (code !== '123456') return { status: 'refused', reason: 'invalid-code' }
            factors.push('authenticator')
            state = { factors: [...factors], backupCodes: true }
            return { status: 'done', value: { backupCodes: ['abcdefghjk'] } }
        },
        async removeAuthenticator() {
            return {
                status: 'confirm',
                needs: ['code'],
                async confirm(proof) {
                    if (proof.code !== '123456') return { status: 'refused', reason: 'invalid-code' }
                    state = NO_SECOND_FACTOR
                    return { status: 'done', value: undefined }
                },
                cancel() {},
            }
        },
        async regenerateBackupCodes() {
            return { status: 'refused', reason: 'failed' }
        },
        async verify() {
            return {
                status: 'confirm',
                needs: ['code'],
                confirm: async (proof) =>
                    proof.code === '123456'
                        ? { status: 'done', value: undefined }
                        : { status: 'refused', reason: 'invalid-code' },
                cancel: () => {},
            }
        },
    }
}

/** What a screen does with an outcome: collect what it asks for, then carry the call on until it is done or refused. */
async function settle<T>(
    outcome: SecondFactorOutcome<T>,
    proof: { code: string },
): Promise<Exclude<SecondFactorOutcome<T>, { status: 'confirm' }>> {
    let current = outcome
    while (current.status === 'confirm') current = await current.confirm(proof)
    return current
}

describe('SecondFactorClient', () => {
    it('can be implemented and walked: set up, then remove after proving it is you', async () => {
        const client = standIn()
        expect(await client.read()).toEqual({ factors: [], backupCodes: false })
        expect(await client.confirmAuthenticator('000000')).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(await client.confirmAuthenticator('123456')).toEqual({
            status: 'done',
            value: { backupCodes: ['abcdefghjk'] },
        })
        expect((await client.read()).factors).toEqual(['authenticator'])

        const removal = await client.removeAuthenticator()
        expect(removal.status).toBe('confirm')
        if (removal.status === 'confirm') expect(removal.needs).toEqual(['code'])
        expect(await settle(removal, { code: '123456' })).toEqual({ status: 'done', value: undefined })
        expect(await client.read()).toEqual({ factors: [], backupCodes: false })
    })

    it('never lets a sensitive change be done without a proof: its first answer cannot be done', () => {
        const removeAtOnce: SecondFactorClient['removeAuthenticator'] = async () =>
            // @ts-expect-error -- a removal must ask for a proof (confirm) or refuse; it is never done on the session alone
            ({ status: 'done', value: undefined })
        const regenerateAtOnce: SecondFactorClient['regenerateBackupCodes'] = async () =>
            // @ts-expect-error -- the same for replacing the backup codes
            ({ status: 'done', value: { backupCodes: [] } })
        expect([removeAtOnce, regenerateAtOnce]).toHaveLength(2)
    })
})
