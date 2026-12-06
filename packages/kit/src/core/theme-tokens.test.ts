import { describe, expect, it } from 'vitest'
import { parseThemeTokens } from './theme-tokens'

describe('parseThemeTokens', () => {
    it('returns what is set, and nothing when left out', () => {
        expect(parseThemeTokens(undefined)).toEqual({})
        expect(parseThemeTokens({})).toEqual({})
        expect(parseThemeTokens({ primaryColor: 'cyan', radius: 'lg' })).toEqual({ primaryColor: 'cyan', radius: 'lg' })
        expect(parseThemeTokens({ primaryColor: undefined })).toEqual({ primaryColor: undefined })
    })

    it('throws on a value that is no object, a token it does not know, or a choice outside the list', () => {
        for (const value of [null, 'teal', ['teal']]) {
            expect(() => parseThemeTokens(value)).toThrow(/must be an object/)
        }
        expect(() => parseThemeTokens({ primaryColour: 'teal' })).toThrow(/have no primaryColour/)
        expect(() => parseThemeTokens({ toString: 'teal' })).toThrow(/have no toString/)
        expect(() => parseThemeTokens({ primaryColor: '#123456' })).toThrow(/primaryColor must be one of dark, /)
        expect(() => parseThemeTokens({ radius: 8 })).toThrow(/radius must be one of xs, sm, md, lg, xl \(got 8\)/)
    })
})
