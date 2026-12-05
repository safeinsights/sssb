import { describe, expect, it } from 'vitest'
import {
    BROWSER_TIME_ZONE,
    canonicalPersonTimeZone,
    canonicalTimeZone,
    formatInstant,
    isIanaTimeZone,
    isPersonTimeZone,
    listTimeZones,
    resolveDisplayTimeZone,
    timeZoneAbbreviation,
} from './time-zone'

// 2026-12-05 18:30 UTC: 12:30 in Chicago (CST, UTC-6), 03:30 the next day in Tokyo.
const AT = '2026-12-05T18:30:00.000Z'

describe('an IANA time zone name', () => {
    it('is a name the runtime knows, in the shape of one', () => {
        for (const name of ['UTC', 'America/Chicago', 'america/chicago', 'US/Central', 'Etc/GMT+5', 'Asia/Tokyo']) {
            expect(isIanaTimeZone(name), name).toBe(true)
        }
        for (const value of [
            '',
            'Europe/Pariss',
            '+05:00',
            '-0600',
            ' UTC',
            'America/',
            'browser',
            42,
            null,
            undefined,
        ]) {
            expect(isIanaTimeZone(value), String(value)).toBe(false)
        }
        // Longer than the bound the column's CHECK holds, whatever it says.
        expect(isIanaTimeZone(`Area/${'x'.repeat(64)}`)).toBe(false)
    })

    it("is stored in the runtime's own spelling", () => {
        expect(canonicalTimeZone('america/chicago')).toBe('America/Chicago')
        expect(canonicalTimeZone('Not/A_Zone')).toBe(undefined)
    })

    it("is a person's setting, as `browser` is, and nothing else is", () => {
        expect(isPersonTimeZone(BROWSER_TIME_ZONE)).toBe(true)
        expect(isPersonTimeZone('Asia/Tokyo')).toBe(true)
        expect(isPersonTimeZone('Browser')).toBe(false)
        expect(canonicalPersonTimeZone(BROWSER_TIME_ZONE)).toBe(BROWSER_TIME_ZONE)
        expect(canonicalPersonTimeZone('asia/tokyo')).toBe('Asia/Tokyo')
        expect(canonicalPersonTimeZone('nowhere')).toBe(undefined)
    })
})

describe('the display time zone', () => {
    it('is the first layer set: the person, then the org, then the deployment', () => {
        const all = { person: 'Asia/Tokyo', org: 'Europe/Paris', deployment: 'America/Chicago' }
        expect(resolveDisplayTimeZone(all)).toBe('Asia/Tokyo')
        expect(resolveDisplayTimeZone({ ...all, person: undefined })).toBe('Europe/Paris')
        expect(resolveDisplayTimeZone({ ...all, person: null, org: null })).toBe('America/Chicago')
    })

    it('is unset when no layer is, so a surface renders as it did before', () => {
        expect(resolveDisplayTimeZone({})).toBe(undefined)
        expect(resolveDisplayTimeZone({ person: null, org: null, deployment: undefined })).toBe(undefined)
    })

    it('passes over a layer that holds no zone', () => {
        expect(resolveDisplayTimeZone({ person: 'Mars/Olympus', org: '+05:00', deployment: 'UTC' })).toBe('UTC')
    })

    it("takes the browser's zone for a person who chose it, and the layers below while it is unknown", () => {
        const layers = { person: BROWSER_TIME_ZONE, org: 'Europe/Paris' }
        expect(resolveDisplayTimeZone({ ...layers, browser: 'Asia/Tokyo' })).toBe('Asia/Tokyo')
        expect(resolveDisplayTimeZone(layers)).toBe('Europe/Paris')
        expect(resolveDisplayTimeZone({ ...layers, browser: 'nonsense' })).toBe('Europe/Paris')
        // The browser's zone counts only for a person who chose it.
        expect(resolveDisplayTimeZone({ org: 'Europe/Paris', browser: 'Asia/Tokyo' })).toBe('Europe/Paris')
    })
})

describe('an instant, formatted', () => {
    it("shows the zone's time and its short name when a zone is set", () => {
        expect(formatInstant(AT, { locale: 'en-US', style: 'dateTime', timeZone: 'America/Chicago' })).toBe(
            'Dec 5, 2026, 12:30 PM CST',
        )
        expect(formatInstant(AT, { locale: 'en-US', style: 'time', timeZone: 'Asia/Tokyo' })).toBe('3:30 AM GMT+9')
        // A day is the zone's day: already the 6th in Tokyo.
        expect(formatInstant(AT, { locale: 'en-US', style: 'day', timeZone: 'Asia/Tokyo' })).toBe('Dec 6, 2026 GMT+9')
        expect(formatInstant(AT, { locale: 'en-US', style: 'day', timeZone: 'UTC' })).toBe('Dec 5, 2026 UTC')
    })

    it('renders exactly as before, with no name, when no zone is set', () => {
        for (const style of ['dateTime', 'time', 'day'] as const) {
            const before = new Intl.DateTimeFormat('es', {
                ...(style === 'time' ? {} : { dateStyle: 'medium' }),
                ...(style === 'day' ? {} : { timeStyle: 'short' }),
                timeZone: 'UTC',
            }).format(Date.parse(AT))
            expect(formatInstant(AT, { locale: 'es', style, timeZone: undefined, unsetTimeZone: 'UTC' })).toBe(before)
        }
        // With no zone of its own, the runtime's.
        expect(formatInstant(AT, { locale: 'en', style: 'dateTime', timeZone: undefined })).toBe(
            new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(Date.parse(AT)),
        )
    })

    it('takes epoch milliseconds and a Date, and gives back a value that is no instant as it came', () => {
        const options = { locale: 'en-US', style: 'time', timeZone: 'UTC' } as const
        expect(formatInstant(Date.parse(AT), options)).toBe('6:30 PM UTC')
        expect(formatInstant(new Date(AT), options)).toBe('6:30 PM UTC')
        expect(formatInstant('yesterday', options)).toBe('yesterday')
    })

    it("names the zone by its short name in the locale, which follows the season's offset", () => {
        expect(timeZoneAbbreviation(Date.parse('2026-07-01T12:00:00Z'), 'en-US', 'America/Chicago')).toBe('CDT')
        expect(timeZoneAbbreviation(Date.parse(AT), 'en-US', 'America/Chicago')).toBe('CST')
    })
})

describe('the zones a picker lists', () => {
    it('lists UTC first, once, and IANA names after it', () => {
        const zones = listTimeZones()
        expect(zones[0]).toBe('UTC')
        expect(zones.filter((zone) => zone === 'UTC')).toHaveLength(1)
        expect(zones).toContain('America/Chicago')
        expect(zones.every(isIanaTimeZone)).toBe(true)
    })
})
