import { describe, expect, it } from 'vitest'
import { expectThemesAgree } from './theme-tokens'

// The check's loading of an app's `config/params.ts` runs in each app's own conformance suite, which holds one.
describe('the theme-tokens check', () => {
    it('passes an app that sets neither, or sets both to one theme', () => {
        expectThemesAgree(undefined, undefined)
        expectThemesAgree(undefined, {})
        expectThemesAgree({ radius: 'lg' }, { radius: 'lg' })
    })

    it('fails a parameter the app does not render, and an export the parameter does not declare', () => {
        expect(() => expectThemesAgree(undefined, { radius: 'lg' })).toThrow(/differ/)
        expect(() => expectThemesAgree({ radius: 'lg' }, {})).toThrow(/differ/)
        expect(() => expectThemesAgree({ radius: 'lg' }, { radius: 'xs' })).toThrow(/differ/)
    })

    it('fails tokens SSSB does not take', () => {
        expect(() => expectThemesAgree({ radius: 'round' }, { radius: 'round' })).toThrow(/radius must be one of/)
    })
})
