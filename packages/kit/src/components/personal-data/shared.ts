import { formatInstant } from '../../core/time-zone'
import { PERSONAL_DATA_PAUSE_REASONS } from '../../core/personal-data-view'

/**
 * A date, without the time, for the personal-data screens, in the active locale. In the display zone
 * (`useDisplayTimeZone()`, `@sssb/kit/components/time-zone`) with its short name where one is set; otherwise UTC with no
 * name, as the copy of a person's data (its README) says its own times are, so the day a person is told does not move
 * with the browser's zone. An unparseable value is shown as given.
 */
export function formatDay(value: string, locale: string, timeZone?: string): string {
    return formatInstant(value, { locale, style: 'day', timeZone, unsetTimeZone: 'UTC' })
}

/** The pause reasons as a Select takes them: the code, and its label from `personalDataRequests.pauseReasons`. */
export function pauseReasonOptions(t: (key: string) => string) {
    return PERSONAL_DATA_PAUSE_REASONS.map((reason) => ({ value: reason, label: t(`pauseReasons.${reason}`) }))
}
