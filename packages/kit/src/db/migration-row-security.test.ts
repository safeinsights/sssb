import { describe, expect, it } from 'vitest'
import { migrationExceptionsOf } from './migration-row-security'
import { migrations } from './migrations/index'

/** What the check does on real Postgres is ../adapters/real/migration-row-security.contract.test.ts's. */
describe('rlsMigrationExceptions', () => {
    const read = (rlsMigrationExceptions: unknown) => migrationExceptionsOf({ rlsMigrationExceptions }, migrations)

    it('is optional, and names migrations of the app with a reason each', () => {
        expect(migrationExceptionsOf({}, migrations)).toEqual({})
        expect(read({ '1001_dockets': 'sets each tenant' })).toEqual({ '1001_dockets': 'sets each tenant' })
    })

    it.each([
        ['a list', ['1001_dockets'], /must be an object/],
        ['a blank reason', { '1001_dockets': ' ' }, /1001_dockets needs its reason/],
        ['a name no migration has', { '1001_docket': 'typo' }, /"1001_docket" is not one of the app's migrations/],
        ["a migration of the framework's", { '0004_jobs': 'mine' }, /"0004_jobs" is not one of the app's migrations/],
        ['a name every object has', { toString: 'inherited' }, /"toString" is not one of the app's migrations/],
    ])('refuses %s', (_what, value, message) => {
        expect(() => read(value)).toThrow(message)
    })
})
