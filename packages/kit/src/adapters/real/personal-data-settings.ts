/**
 * The personal-data settings a real server reads (safeinsights/sssb#101), both optional:
 *
 * - `PERSONAL_DATA_EXPORT_MAX_BYTES`: the largest copy of a person's data the scheduled tick makes, in bytes of its
 *   zip (the request service's `PERSONAL_DATA_EXPORT_MAX_BYTES`, 25 MiB, when unset). The copy is built in the
 *   server's memory, so measure the largest one against the server's memory before raising it (cutover row
 *   `personal-data-export-size`).
 */

/** The variable that sets the export's size bound. */
export const EXPORT_MAX_BYTES_ENV = 'PERSONAL_DATA_EXPORT_MAX_BYTES'

/**
 * The export's size bound from the server's environment: undefined when unset (the service's default), else a whole
 * number of bytes above 0, written in plain digits. Throws, naming the variable, on anything else.
 */
export function exportMaxBytesSetting(env: Readonly<Record<string, string | undefined>>): number | undefined {
    const value = env[EXPORT_MAX_BYTES_ENV]
    if (value === undefined || value === '') return undefined
    const bytes = /^[1-9][0-9]*$/.test(value) ? Number(value) : Number.NaN
    if (!Number.isSafeInteger(bytes)) {
        throw new Error(
            `${EXPORT_MAX_BYTES_ENV} "${value}" is not a whole number of bytes above 0 (26214400 is 25 MiB). ` +
                'Set it in plain digits, or unset it for the default',
        )
    }
    return bytes
}
