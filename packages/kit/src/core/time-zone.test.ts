import { describe, expect, it } from 'vitest'
import {
    BROWSER_TIME_ZONE,
    canonicalPersonTimeZone,
    canonicalTimeZone,
    formatInstant,
    isFilterDay,
    isIanaTimeZone,
    isPersonTimeZone,
    listTimeZones,
    resolveDisplayTimeZone,
    timeZoneAbbreviation,
    zonedDayEnd,
    zonedDayStart,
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

// A day filter's bounds (safeinsights/sssb#473): a day in the zone the screen shows times in, turned into instants in
// Node or the browser, never in SQL.
describe('a day, as instants in a zone', () => {
    it.each([
        ['UTC', '2026-12-10', '2026-12-10T00:00:00.000Z', '2026-12-11T00:00:00.000Z'],
        ['Asia/Kolkata', '2026-12-10', '2026-12-09T18:30:00.000Z', '2026-12-10T18:30:00.000Z'],
        ['America/Chicago', '2026-12-10', '2026-12-10T06:00:00.000Z', '2026-12-11T06:00:00.000Z'],
        // The clocks go forward (a 23-hour day) and back (a 25-hour day).
        ['America/New_York', '2026-03-08', '2026-03-08T05:00:00.000Z', '2026-03-09T04:00:00.000Z'],
        ['America/New_York', '2026-11-01', '2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z'],
        // Midnight itself was skipped: the day begins at its first instant, 01:00.
        ['America/Sao_Paulo', '2018-11-04', '2018-11-04T03:00:00.000Z', '2018-11-05T02:00:00.000Z'],
        // The day before a whole day was skipped ends where the day after it begins.
        ['Pacific/Apia', '2011-12-29', '2011-12-29T10:00:00.000Z', '2011-12-30T10:00:00.000Z'],
        ['Pacific/Apia', '2011-12-31', '2011-12-30T10:00:00.000Z', '2011-12-31T10:00:00.000Z'],
        ['UTC', '9998-12-31', '9998-12-31T00:00:00.000Z', '9999-01-01T00:00:00.000Z'],
    ])('in %s, %s runs from %s to %s', (zone, day, start, end) => {
        expect(zonedDayStart(day, zone)).toBe(start)
        expect(zonedDayEnd(day, zone)).toBe(end)
    })

    it.each([
        ['Pacific/Apia', '2011-12-30'],
        ['UTC', '2021-02-30'],
        ['UTC', '1969-12-31'],
        ['UTC', '9999-01-01'],
        ['UTC', '2026-12-1'],
        ['Not/AZone', '2026-12-10'],
        // An offset is no IANA name (`isIanaTimeZone`), though Intl would take it.
        ['+05:30', '2026-12-10'],
    ])('has no instants in %s for %s', (zone, day) => {
        expect(zonedDayStart(day, zone)).toBeNull()
        expect(zonedDayEnd(day, zone)).toBeNull()
    })

    it('reads a zone in any letter case as the zone it names', () => {
        expect(zonedDayStart('2026-12-10', 'america/chicago')).toBe('2026-12-10T06:00:00.000Z')
    })

    it('admits a filter day only in the years it takes', () => {
        expect(isFilterDay('1970-01-01')).toBe(true)
        expect(isFilterDay('9998-12-31')).toBe(true)
        expect(isFilterDay('2024-02-29')).toBe(true)
        expect(isFilterDay('2023-02-29')).toBe(false)
    })
})
