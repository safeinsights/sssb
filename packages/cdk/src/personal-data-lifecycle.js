// @ts-check
// The storage bucket's backstop for copies of a person's data (safeinsights/sssb#388), in a module of its own with no
// CDK in it, so a check outside this package can read it (tests/tooling/personal-data-lifecycle.test.ts).

/**
 * Where @sssb/kit stores a copy of a person's data (an export): `personal-data/<tenant>/<request>/<uuid>.zip`
 * (`exportPrefix`, the kit's server-lib/personal-data-export-keys.ts). The trailing slash is load-bearing: the erasure
 * log lives under `personal-data-log/`, which a prefix without it would match, and the lifecycle rule must never
 * expire the log.
 */
export const PERSONAL_DATA_COPY_PREFIX = 'personal-data/'

/**
 * After how many days the bucket expires an object under `PERSONAL_DATA_COPY_PREFIX`: ceil((7 days + 30 minutes) /
 * 1 day) = 8, from the kit's `PERSONAL_DATA_EXPORT_TTL_MS` (how long a copy is kept once made) and
 * `PERSONAL_DATA_EXPORT_SETTLE_MS` (how long after an export ended its cleanup still looks for a late copy), both in
 * server-lib/personal-data-export-keys.ts. The kit deletes every copy whose export row it still has (at its expiry,
 * its cleanup, or the person's erasure); the rule is for a copy whose row a database restore lost, which nothing
 * else will ever delete. Each run stores its copy under a key of its own and never writes it again, so an object's
 * age is its time since that put. This package never imports the kit (ADR-0014, rule 4), so the
 * number is written here once and tests/tooling/personal-data-lifecycle.test.ts holds it to the kit's constants.
 */
export const PERSONAL_DATA_COPY_EXPIRY_DAYS = 8
