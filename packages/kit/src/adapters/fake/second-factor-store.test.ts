import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'
import { dataDir } from './data-dir'
import { readSecondFactorStore, secondFactorStateFor } from './second-factor-store'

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
