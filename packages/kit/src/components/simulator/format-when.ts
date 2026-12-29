import { formatInstant } from '../../core/time-zone'

/**
 * Human timestamp for Simulator surfaces (mail rows, snapshot rows, event log), whose rows are read once the page is
 * live. A screen that a server may render with its rows takes `useFormatInstant` instead (../time-zone). Falls back to
 * the raw value when it isn't a parseable instant (the static twin stamps some rows with plain labels). Pure helper:
 * the locale and the display zone (`useDisplayTimeZone()`, `@sssb/kit/components/time-zone`) arrive from the caller.
 * With no display zone it shows the runtime's own zone (the browser's, once the page is live) with no zone name, as it
 * always did.
 */
export function formatWhen(value: string, locale: string, timeZone?: string): string {
    return formatInstant(value, { locale, style: 'dateTime', timeZone })
}

/**
 * Time-only variant for compact rows (the Events log's right-aligned column): drops the date so a
 * narrow row shows just the clock time. Same invalid-instant fallback and zone as formatWhen.
 */
export function formatTimeShort(value: string, locale: string, timeZone?: string): string {
    return formatInstant(value, { locale, style: 'time', timeZone })
}
