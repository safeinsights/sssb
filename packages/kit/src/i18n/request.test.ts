import { describe, expect, it, vi } from 'vitest'
import enFramework from './messages/en.json'
import esFramework from './messages/es.json'

// The request config as next-intl calls it: `getRequestConfig` hands back the function it is given.
vi.mock('next-intl/server', () => ({ getRequestConfig: (config: unknown) => config }))
vi.mock('../server-lib/display-time-zone', () => ({ requestDisplayTimeZone: async () => ({ timeZone: undefined }) }))

type Config = (params: { requestLocale: Promise<string | undefined> }) => Promise<{
    locale: string
    messages: { personalData: { sections: { notifications: { title: string } } } }
}>

describe("the request config's catalog", () => {
    it("serves the app's override of a framework key over the framework's message, in each locale", async () => {
        const config = (await import('./request')).default as unknown as Config
        // The fixture's catalog overrides this framework key (test-fixture/messages/*.json).
        const en = await config({ requestLocale: Promise.resolve('en') })
        const es = await config({ requestLocale: Promise.resolve('es') })
        expect(enFramework.personalData.sections.notifications.title).not.toBe('Harbor notices')
        expect(en.messages.personalData.sections.notifications.title).toBe('Harbor notices')
        expect(esFramework.personalData.sections.notifications.title).not.toBe('Avisos del puerto')
        expect(es.messages.personalData.sections.notifications.title).toBe('Avisos del puerto')
        // The framework's other keys in the namespace stay.
        expect(en.messages.personalData.sections).toMatchObject({
            agreements: enFramework.personalData.sections.agreements,
        })
    })
})
