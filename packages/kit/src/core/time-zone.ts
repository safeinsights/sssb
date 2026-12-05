/**
 * The display time zone (safeinsights/sssb#454): which zone SSSB shows a time in, and how. Storage stays UTC; this is
 * display only.
 *
 * The zone is layered. The first layer set wins:
 *
 * 1. the person's own setting (`AuthUser.timeZone`): an IANA name, or `browser`, "use my browser's zone";
 * 2. the org's (`organizations.time_zone`, migration 0027), set by the org's admins;
 * 3. the deployment's default (`params.ui.timeZone`, which `SssbApp` passes as `DISPLAY_TIME_ZONE`);
 * 4. none: every surface renders as it did before there was a display zone; the server's own zone (UTC on Lambda)
 *    is then next-intl's.
 *
 * Layer 4 is "unset", not a zone: {@link resolveDisplayTimeZone} answers `undefined`, and {@link formatInstant} then
 * formats exactly as SSSB did before, with no abbreviation (the personal-data screens' days in UTC, the Simulator's
 * and the bell's times in the runtime's zone: the browser's, once the page is live). With a zone, every time carries the zone's short name ("CST", "GMT-6").
 *
 * Pure TypeScript: the client screens, the server and the static demo all read it.
 */

/** A person's setting that means "use my browser's zone": the browser resolves it, so the server never can. */
export const BROWSER_TIME_ZONE = 'browser'

/**
 * The longest name accepted. The longest IANA name today is 32 characters (`America/Argentina/ComodRivadavia`); the
 * bound keeps what a request may store small. Migration 0027's CHECK holds the column to the same bound.
 */
const TIME_ZONE_MAX_LENGTH = 64

/**
 * The shape of an IANA name: `Area/Location[/Sublocation]`, or a single word (`UTC`). It refuses an offset (`+05:00`,
 * which recent engines accept as a zone), so a stored value is always a name. Migration 0027's CHECK is the same
 * pattern, as `@sssb/cdk`'s check of `params.ui.timeZone` is.
 */
const TIME_ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/

/**
 * Whether `value` is an IANA time zone name the runtime knows: the shape above, within the bound, and one
 * `Intl.DateTimeFormat` accepts. Accepts an alias (`US/Central`) and any letter case, as `Intl` does; store
 * {@link canonicalTimeZone}'s answer, not the raw value.
 */
export function isIanaTimeZone(value: unknown): value is string {
    if (typeof value !== 'string' || value.length === 0 || value.length > TIME_ZONE_MAX_LENGTH) return false
    if (!TIME_ZONE_PATTERN.test(value)) return false
    try {
        new Intl.DateTimeFormat('en', { timeZone: value })
        return true
    } catch {
        return false
    }
}

/** The runtime's own spelling of a valid name (`america/chicago` is `America/Chicago`); undefined for an invalid one. */
export function canonicalTimeZone(value: unknown): string | undefined {
    if (!isIanaTimeZone(value)) return undefined
    return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone
}

/** Whether `value` is a person's setting: an IANA name, or {@link BROWSER_TIME_ZONE}. */
export function isPersonTimeZone(value: unknown): value is string {
    return value === BROWSER_TIME_ZONE || isIanaTimeZone(value)
}

/** A person's setting as it is stored: `browser`, or the runtime's spelling of a name; undefined for anything else. */
export function canonicalPersonTimeZone(value: unknown): string | undefined {
    return value === BROWSER_TIME_ZONE ? BROWSER_TIME_ZONE : canonicalTimeZone(value)
}

/** Each layer as it is stored or configured; null, undefined and an invalid value are all "not set". */
export interface DisplayTimeZoneLayers {
    /** The person's setting: an IANA name or {@link BROWSER_TIME_ZONE}. */
    person?: string | null | undefined
    /** The browser's own zone, where one is known (in the browser); read only when `person` is `browser`. */
    browser?: string | null | undefined
    /** The org's `time_zone`. */
    org?: string | null | undefined
    /** The deployment's default (`DISPLAY_TIME_ZONE`). */
    deployment?: string | null | undefined
}

/**
 * The zone to display in: the first layer set, in the order person, org, deployment, or `undefined` when none is (the
 * surface then renders as it did before). A person's `browser` takes the browser's zone when it is known, and is
 * otherwise passed over to the layers below it, as on the server, which cannot know it.
 */
export function resolveDisplayTimeZone(layers: DisplayTimeZoneLayers): string | undefined {
    if (layers.person === BROWSER_TIME_ZONE) {
        const browser = canonicalTimeZone(layers.browser)
        if (browser) return browser
    } else {
        const person = canonicalTimeZone(layers.person)
        if (person) return person
    }
    return canonicalTimeZone(layers.org) ?? canonicalTimeZone(layers.deployment)
}

/** What {@link formatInstant} shows: a date and a time, a time alone, or a day alone. */
export type InstantStyle = 'dateTime' | 'time' | 'day'

const STYLES: Record<InstantStyle, Intl.DateTimeFormatOptions> = {
    dateTime: { dateStyle: 'medium', timeStyle: 'short' },
    time: { timeStyle: 'short' },
    day: { dateStyle: 'medium' },
}

/** The zone's short name at an instant, in a locale ("CST", "CDT", "GMT-6", "UTC"); the name itself if none. */
export function timeZoneAbbreviation(at: number | Date, locale: string, timeZone: string): string {
    const part = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'short' })
        .formatToParts(at)
        .find((p) => p.type === 'timeZoneName')
    return part?.value ?? timeZone
}

export interface FormatInstantOptions {
    locale: string
    style: InstantStyle
    /** The resolved display zone ({@link resolveDisplayTimeZone}); undefined when no layer is set. */
    timeZone: string | undefined
    /**
     * The zone this surface used before there was a display zone, for `timeZone` undefined: `'UTC'` for the
     * personal-data screens' days, undefined (the runtime's own zone) for the rest.
     */
    unsetTimeZone?: string | undefined
}

/**
 * An instant (an ISO string, epoch milliseconds or a `Date`) for display. With a zone it is shown in that zone,
 * followed by the zone's short name; without one, exactly as SSSB showed it before (`unsetTimeZone`, no name). A
 * value that is not an instant is returned as given, as the Simulator's rows that carry a plain label need.
 */
export function formatInstant(value: string | number | Date, options: FormatInstantOptions): string {
    const at = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value)
    if (Number.isNaN(at)) return typeof value === 'string' ? value : String(value)
    const { locale, style, timeZone, unsetTimeZone } = options
    if (timeZone !== undefined && isIanaTimeZone(timeZone)) {
        const shown = new Intl.DateTimeFormat(locale, { ...STYLES[style], timeZone }).format(at)
        return `${shown} ${timeZoneAbbreviation(at, locale, timeZone)}`
    }
    return new Intl.DateTimeFormat(locale, { ...STYLES[style], timeZone: unsetTimeZone }).format(at)
}

/**
 * Every IANA zone the runtime lists, for a picker; `UTC` first, as some engines leave it out of the list. An engine
 * with no `Intl.supportedValuesOf` lists `UTC` alone.
 */
export function listTimeZones(): string[] {
    const listed = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
    return ['UTC', ...listed.filter((zone) => zone !== 'UTC')]
}
