import { isValidElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthUser } from '../ports/auth'

/**
 * The server's resolution of the display time zone for a request (safeinsights/sssb#454): the signed-in person's
 * setting, then their active org's row, then `DISPLAY_TIME_ZONE`; and what it hands next-intl's request config and the
 * layouts' `DisplayTimeZone`. The adapters and the org's row are stood in for; the layers' own rules are
 * `core/time-zone.test.ts`'s.
 */
const h = vi.hoisted(() => ({
    getCurrentUser: vi.fn<() => Promise<AuthUser | null>>(),
    orgTimeZoneForSlugs: vi.fn<(db: unknown, tenantSlug: string, orgSlug: string) => Promise<string | null>>(),
}))
vi.mock('../adapters/index', () => ({ auth: { getCurrentUser: h.getCurrentUser }, db: {} }))
vi.mock('../db/org-time-zone', () => ({ orgTimeZoneForSlugs: h.orgTimeZoneForSlugs }))
// The react-server build's `getRequestConfig` hands back the function it is given; the client build, which a unit test
// resolves, throws instead.
vi.mock('next-intl/server', () => ({ getRequestConfig: <T,>(make: T) => make }))

const PERSON: AuthUser = {
    id: 'fixture-crew',
    name: 'Crew',
    email: 'crew@example.test',
    emailVerified: true,
    role: 'member',
    locale: 'en',
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    restricted: false,
}

beforeEach(() => {
    h.getCurrentUser.mockReset().mockResolvedValue(PERSON)
    h.orgTimeZoneForSlugs.mockReset().mockResolvedValue(null)
})
afterEach(() => {
    vi.unstubAllEnvs()
})

async function resolve() {
    const { requestDisplayTimeZone } = await import('./display-time-zone')
    return requestDisplayTimeZone()
}

describe("a request's display time zone", () => {
    it("is the person's own, before their org's and the deployment's", async () => {
        vi.stubEnv('DISPLAY_TIME_ZONE', 'America/Chicago')
        h.getCurrentUser.mockResolvedValue({ ...PERSON, timeZone: 'Asia/Tokyo' })
        h.orgTimeZoneForSlugs.mockResolvedValue('Europe/Paris')
        expect(await resolve()).toEqual({ timeZone: 'Asia/Tokyo', browser: false })
    })

    it("is their active org's when they have none, read by the session's own tenant and org", async () => {
        vi.stubEnv('DISPLAY_TIME_ZONE', 'America/Chicago')
        h.orgTimeZoneForSlugs.mockResolvedValue('Europe/Paris')
        expect(await resolve()).toEqual({ timeZone: 'Europe/Paris', browser: false })
        expect(h.orgTimeZoneForSlugs).toHaveBeenCalledWith({}, 'harbor', 'depot')
    })

    it("is the deployment's when neither is set, and unset when nothing is", async () => {
        vi.stubEnv('DISPLAY_TIME_ZONE', 'America/Chicago')
        expect(await resolve()).toEqual({ timeZone: 'America/Chicago', browser: false })
        vi.stubEnv('DISPLAY_TIME_ZONE', '')
        expect(await resolve()).toEqual({ timeZone: undefined, browser: false })
    })

    it("says the person chose their browser's, and resolves the layers below it for the server", async () => {
        h.getCurrentUser.mockResolvedValue({ ...PERSON, timeZone: 'browser' })
        h.orgTimeZoneForSlugs.mockResolvedValue('Europe/Paris')
        expect(await resolve()).toEqual({ timeZone: 'Europe/Paris', browser: true })
    })

    it("is the deployment's alone for a request with no one signed in, or no session to read", async () => {
        vi.stubEnv('DISPLAY_TIME_ZONE', 'America/Chicago')
        h.getCurrentUser.mockResolvedValue(null)
        expect(await resolve()).toEqual({ timeZone: 'America/Chicago', browser: false })
        h.getCurrentUser.mockRejectedValue(new Error('`headers` was called outside a request scope'))
        expect(await resolve()).toEqual({ timeZone: 'America/Chicago', browser: false })
        expect(h.orgTimeZoneForSlugs).not.toHaveBeenCalled()
    })

    it('passes over an unreadable org row, saying so, and fails on a deployment zone that is no zone', async () => {
        vi.stubEnv('DISPLAY_TIME_ZONE', 'America/Chicago')
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            h.orgTimeZoneForSlugs.mockRejectedValue(new Error('column "time_zone" does not exist'))
            expect(await resolve()).toEqual({ timeZone: 'America/Chicago', browser: false })
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('column "time_zone" does not exist'))
        } finally {
            warn.mockRestore()
        }
        h.orgTimeZoneForSlugs.mockResolvedValue(null)
        vi.stubEnv('DISPLAY_TIME_ZONE', 'Mars/Olympus')
        await expect(resolve()).rejects.toThrow(/DISPLAY_TIME_ZONE/)
    })
})

describe("what the request's zone reaches", () => {
    it("next-intl's request config: the zone when a layer is set, and no `timeZone` at all when none is", async () => {
        const { default: requestConfig } = await import('../i18n/request')
        const make = requestConfig as unknown as (p: { requestLocale: Promise<string> }) => Promise<object>
        const config = (requestLocale: string) => make({ requestLocale: Promise.resolve(requestLocale) })
        h.orgTimeZoneForSlugs.mockResolvedValue('Europe/Paris')
        expect(await config('en')).toMatchObject({ locale: 'en', timeZone: 'Europe/Paris' })
        h.orgTimeZoneForSlugs.mockResolvedValue(null)
        expect(await config('en')).not.toHaveProperty('timeZone')
    })

    it("the layouts' DisplayTimeZone: the provider, given the zone and the browser flag", async () => {
        const { DisplayTimeZone } = await import('./display-time-zone')
        const { DisplayTimeZoneProvider } = await import('../components/time-zone')
        h.getCurrentUser.mockResolvedValue({ ...PERSON, timeZone: 'browser' })
        h.orgTimeZoneForSlugs.mockResolvedValue('Europe/Paris')
        const element = await DisplayTimeZone({ children: 'page' })
        expect(isValidElement(element)).toBe(true)
        expect(element.type).toBe(DisplayTimeZoneProvider)
        expect(element.props).toEqual({ timeZone: 'Europe/Paris', browser: true, children: 'page' })
    })
})
