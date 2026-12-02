import { PERSONAL_DATA_PAUSE_REASONS } from '../../core/personal-data-view'

/**
 * A date, without the time, for the personal-data screens: the day the server wrote the instant in, in the
 * active locale. UTC, as the copy of a person's data (its README) says its own times are, so the day a person is
 * told does not move with the browser's zone. An unparseable value is shown as given.
 */
export function formatDay(value: string, locale: string): string {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return value
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(date)
}

/** The pause reasons as a Select takes them: the code, and its label from `personalDataRequests.pauseReasons`. */
export function pauseReasonOptions(t: (key: string) => string) {
    return PERSONAL_DATA_PAUSE_REASONS.map((reason) => ({ value: reason, label: t(`pauseReasons.${reason}`) }))
}
