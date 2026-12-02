import { describe, expect, it } from 'vitest'
import { EXPORT_MAX_BYTES_ENV, exportMaxBytesSetting } from './personal-data-settings'

describe('exportMaxBytesSetting', () => {
    it('is undefined (the default) when unset or empty', () => {
        expect(exportMaxBytesSetting({})).toBeUndefined()
        expect(exportMaxBytesSetting({ [EXPORT_MAX_BYTES_ENV]: '' })).toBeUndefined()
    })

    it('reads a whole number of bytes above 0, in plain digits', () => {
        expect(exportMaxBytesSetting({ [EXPORT_MAX_BYTES_ENV]: '52428800' })).toBe(52_428_800)
        expect(exportMaxBytesSetting({ [EXPORT_MAX_BYTES_ENV]: '1' })).toBe(1)
    })

    it('refuses anything else, naming the variable', () => {
        for (const value of ['0', '-5', '1.5', '25MB', '1e6', ' 100', '0x10', '012', '99999999999999999999']) {
            expect(() => exportMaxBytesSetting({ [EXPORT_MAX_BYTES_ENV]: value }), value).toThrow(EXPORT_MAX_BYTES_ENV)
        }
    })
})
