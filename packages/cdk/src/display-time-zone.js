// @ts-check

/**
 * The shape of an IANA time zone name, as @sssb/kit's `core/time-zone.ts` holds a value to (`TIME_ZONE_PATTERN`): an
 * `Area/Location` path, or one word such as `UTC`, and never an offset such as `+05:00`. This package's test checks
 * the two agree, through the framework each app resolves.
 */
const TIME_ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/

/** The longest name accepted, as @sssb/kit's `TIME_ZONE_MAX_LENGTH`. */
const TIME_ZONE_MAX_LENGTH = 64

/**
 * Whether `value` is an IANA time zone name this Node knows: the shape and bound above, and one `Intl.DateTimeFormat`
 * accepts. The synth's Node and the server's may carry different ICU data, so the server checks again: a name its
 * runtime does not know makes it throw (@sssb/kit's `adapters/display-time-zone.ts`).
 * @param {unknown} value
 * @returns {value is string}
 */
export function isIanaTimeZone(value) {
    if (typeof value !== 'string' || value.length === 0 || value.length > TIME_ZONE_MAX_LENGTH) return false
    if (!TIME_ZONE_PATTERN.test(value)) return false
    try {
        new Intl.DateTimeFormat('en', { timeZone: value })
        return true
    } catch {
        return false
    }
}

/**
 * The server's settings for an app's `params.ui`, or a thrown error naming what is wrong. `timeZone`, the deployment's
 * display time zone (safeinsights/sssb#454), sets `DISPLAY_TIME_ZONE`; left out (or undefined), nothing is set and the
 * app renders every time as it did before. `theme` sets nothing here (./theme-tokens.js checks it). A key the construct
 * does not know is refused, so a typo is not silently dropped.
 * @param {unknown} ui
 * @returns {Record<string, string>}
 */
export function uiEnvironment(ui) {
    if (ui === undefined) return {}
    if (typeof ui !== 'object' || ui === null || Array.isArray(ui)) {
        throw new Error(`SssbApp: params.ui must be an object (got ${JSON.stringify(ui)})`)
    }
    const unknown = Object.keys(ui).filter((key) => key !== 'timeZone' && key !== 'theme')
    if (unknown.length > 0) {
        throw new Error(`SssbApp: params.ui has no ${unknown.join(', ')} (it takes timeZone, theme)`)
    }
    const timeZone = /** @type {{ timeZone?: unknown }} */ (ui).timeZone
    if (timeZone === undefined) return {}
    if (!isIanaTimeZone(timeZone)) {
        throw new Error(
            `SssbApp: params.ui.timeZone must be an IANA time zone name such as America/Chicago (got ${JSON.stringify(timeZone)})`,
        )
    }
    return { DISPLAY_TIME_ZONE: timeZone }
}
