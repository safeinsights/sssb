import { describe, expect, it } from 'vitest'
import { composeMessages } from './messages'

describe('composeMessages', () => {
    it("serves the app's message where both catalogs hold a key, and keeps the framework's others", () => {
        const framework = { auth: { signInTitle: 'Sign in', signInSubtitle: 'framework' }, shell: { badge: 'demo' } }
        const app = { auth: { signInSubtitle: 'app' }, welcome: { title: 'Hello' } }
        expect(composeMessages({ framework, app })).toEqual({
            auth: { signInTitle: 'Sign in', signInSubtitle: 'app' },
            shell: { badge: 'demo' },
            welcome: { title: 'Hello' },
        })
    })

    it('does not change either catalog', () => {
        const framework = { auth: { signInSubtitle: 'framework' } }
        const app = { auth: { signInSubtitle: 'app' } }
        composeMessages({ framework, app })
        expect(framework).toEqual({ auth: { signInSubtitle: 'framework' } })
        expect(app).toEqual({ auth: { signInSubtitle: 'app' } })
    })
})
