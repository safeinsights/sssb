/**
 * Where a copy of a person's data (an export, ./personal-data.ts) is stored, and how long it may stay there. A module
 * of its own, importing nothing, so that a check outside the kit can read the numbers a storage lifecycle rule derives
 * from: @sssb/cdk's `SssbApp` expires everything under `personal-data/` after
 * ceil((`PERSONAL_DATA_EXPORT_TTL_MS` + `PERSONAL_DATA_EXPORT_SETTLE_MS`) / 1 day) days, a backstop for a copy whose
 * export row a database restore lost (safeinsights/sssb#388), and tests/tooling/personal-data-lifecycle.test.ts holds
 * the two to each other.
 */

const DAY_MS = 86_400_000

/** How long a copy is kept once it is made: 7 days. */
export const PERSONAL_DATA_EXPORT_TTL_MS = 7 * DAY_MS

/**
 * How long after an export ended (`cancelled` or `expired`, from its `completed_at`) its cleanup run keeps it due, even
 * with nothing under its prefix: a put by a run that was cut off may still land within it. Only after it, with the
 * prefix empty, does the cleanup forget the export's key and its subject.
 */
export const PERSONAL_DATA_EXPORT_SETTLE_MS = 30 * 60_000

/** Where an export's copies are stored: each run's under a key of its own, below the export's prefix. */
export const exportPrefix = (tenantId: string, requestId: string): string => `personal-data/${tenantId}/${requestId}/`
