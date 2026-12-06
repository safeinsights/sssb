import { canonicalTimeZone } from '../core/time-zone'

type Env = Record<string, string | undefined>

/**
 * The deployment's default display time zone, `DISPLAY_TIME_ZONE` (safeinsights/sssb#454): an IANA name, which
 * `SssbApp` sets from the app's `params.ui.timeZone`. Optional in every mode: unset (or empty), no deployment layer,
 * and SSSB renders as it did before. A value that is not an IANA name throws, naming the variable, so a mistyped
 * zone fails loudly instead of being passed over. The layers above it are `@sssb/kit/core/time-zone`'s.
 */
export function deploymentTimeZone(env: Env = process.env): string | undefined {
    const raw = env['DISPLAY_TIME_ZONE']
    if (raw === undefined || raw === '') return undefined
    const zone = canonicalTimeZone(raw)
    if (zone === undefined) {
        throw new Error(
            `DISPLAY_TIME_ZONE must be an IANA time zone name such as America/Chicago (got ${JSON.stringify(raw)})`,
        )
    }
    return zone
}
