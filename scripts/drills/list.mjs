// @ts-check
/**
 * THE SAFEGUARDS SSSB DRILLS (safeinsights/sssb#1205): each entry takes one out and names the test that must then fail.
 * `pnpm drill` runs them; docs/ci-checks.md says when CI does. A change that adds a safeguard of this kind (a lock, an
 * isolation or authorization check, an expiry) adds its entry here.
 *
 * `take` is found exactly once in `file` (give it enough around it), `leave` is what stands there instead, and `fails` is
 * part of the name of a test in `test` that fails without the safeguard. The file is read through Vitest, so a drill
 * reaches only what a test imports: nothing a test reads from disk, and nothing Node loads itself (`packages/tools`).
 *
 * @typedef {{ id: string, file: string, take: string, leave: string, suite: 'unit' | 'contract', project: string,
 *     test: string, fails: string }} Drill
 */

const DB = 'packages/kit/src/db'
const SERVER = 'packages/kit/src/server-lib'

/** Two workers on one row, on real Postgres. */
const overlap = /** @type {const} */ ({ suite: 'contract', project: 'kit', test: `${DB}/overlap.contract.test.ts` })
/** The RDS Data API driver's describe, on real Postgres through the emulator. */
const describing = /** @type {const} */ ({
    suite: 'contract',
    project: 'kit',
    test: 'packages/kit/src/adapters/real/rds-data-describe.contract.test.ts',
})
/** The one-call tenant read, on real Postgres. */
const reading = /** @type {const} */ ({
    suite: 'contract',
    project: 'kit',
    test: 'packages/kit/src/adapters/real/tenant-read.contract.test.ts',
})
/** The owner pass's check on migrations, on real Postgres. */
const migrating = /** @type {const} */ ({
    suite: 'contract',
    project: 'kit',
    test: 'packages/kit/src/adapters/real/migration-row-security.contract.test.ts',
})
const unit = (/** @type {string} */ test) => /** @type {const} */ ({ suite: 'unit', project: 'kit', test })

/** @type {Drill[]} */
export const DRILLS = [
    // ---- one worker of two acts ----
    {
        id: 'webhook-delivery-lock',
        file: `${DB}/webhooks.ts`,
        take: ".where('d.id', '=', delivery.id)\n            .$call(family.lockRow)",
        leave: ".where('d.id', '=', delivery.id)",
        ...overlap,
        fails: 'post a due webhook delivery once',
    },
    {
        id: 'schedule-spawn-lock',
        file: `${DB}/schedules.ts`,
        take: "'next_run_at'])\n            .where('id', '=', schedule.id)\n            .$call(family.lockRow)",
        leave: "'next_run_at'])\n            .where('id', '=', schedule.id)",
        ...overlap,
        fails: 'spawn a due schedule once',
    },
    {
        id: 'job-status-lock',
        file: `${DB}/jobs.ts`,
        take: "'requested_by'])\n            .where('id', '=', jobId)\n            .$call(family.lockRow)",
        leave: "'requested_by'])\n            .where('id', '=', jobId)",
        ...overlap,
        fails: 'one job status move it once',
    },
    {
        id: 'device-poll-lock',
        file: `${DB}/device-logins.ts`,
        take: '.$call((query) => family.lockRow(query))',
        leave: '',
        ...overlap,
        fails: 'one device login are judged in turn',
    },
    {
        id: 'personal-data-claim',
        file: `${DB}/personal-data.ts`,
        take: ".where((eb) => eb.or([eb('next_run_at', 'is', null), eb('next_run_at', '<=', claim.now)]))\n            .returningAll()",
        leave: '.returningAll()',
        ...overlap,
        fails: 'one claims it',
    },
    {
        id: 'simulated-world-rewrite-lock',
        file: 'packages/kit/src/adapters/fake/pglite-dialect.ts',
        take: 'const release = await this.#lock.acquire()\n        try {\n            return await work()',
        leave: 'const release = () => {}\n        try {\n            return await work()',
        ...unit('packages/kit/src/adapters/fake/world-rewrite.test.ts'),
        fails: 'a query asked for while a reset waits to start runs on the new world',
    },
    // ---- who may act, and where ----
    {
        id: 'tenant-role',
        file: `${DB}/with-tenant.ts`,
        take: "set_config('role', 'app_user', true), ",
        leave: '',
        ...unit('packages/kit/src/testing/conformance.test.ts'),
        fails: 'the full RLS proof suite passes',
    },
    {
        id: 'pg-open-transaction-closed',
        file: 'packages/kit/src/adapters/real/db.ts',
        take: 'client.release(discard === true || leftInTransaction(client))',
        leave: 'client.release(discard === true)',
        suite: 'contract',
        project: 'kit',
        test: 'packages/kit/src/adapters/real/server-pool.contract.test.ts',
        fails: 'a connection released with its transaction open is closed',
    },
    {
        id: 'data-api-open-transaction-ended',
        file: 'packages/kit/src/adapters/real/rds-data-dialect.ts',
        take: 'if (!asConnection(connection).transactionId) return',
        leave: 'return',
        suite: 'contract',
        project: 'kit',
        test: 'packages/kit/src/adapters/real/rds-data.contract.test.ts',
        fails: 'is rolled back when its connection is released',
    },
    {
        id: 'authorize-refuses',
        file: 'packages/kit/src/authz/authorize.ts',
        take: 'if (!defineAbilitiesFor(actor).can(action, subject)) {',
        leave: 'if (false) {',
        ...unit('packages/kit/src/authz/authorize.test.ts'),
        fails: 'throws ForbiddenError when the action is denied',
    },
    {
        id: 'session-org-slug',
        file: `${DB}/session-org.ts`,
        take: 'if (row.slug !== user.orgSlug) return null',
        leave: '',
        ...unit(`${DB}/session-scope.test.ts`),
        fails: 'for a team the user object names now that is not the one its row was read for',
    },
    {
        id: 'session-org-tenant',
        file: `${DB}/session-org.ts`,
        take: 'if (row.tenantSlug !== user.tenantSlug) return null',
        leave: '',
        ...unit(`${DB}/session-scope.test.ts`),
        fails: 'for a tenant the user object names now that is not the one its row was read for',
    },
    {
        id: 'session-org-database',
        file: `${DB}/session-org.ts`,
        take: 'if (row.db !== db) return null',
        leave: '',
        ...unit(`${DB}/session-scope.test.ts`),
        fails: 'from another database than the one its row was read from',
    },
    {
        id: 'session-org-write',
        file: `${DB}/session-org.ts`,
        take: 'if (row.asOf !== orgWrites()) return null',
        leave: '',
        ...unit(`${DB}/session-scope.test.ts`),
        fails: 'after the kit writes an org row',
    },
    {
        id: 'session-org-write-during-read',
        file: 'packages/kit/src/adapters/org-rows.ts',
        take: 'readAt.set(row, asOf)',
        leave: 'readAt.set(row, orgWrites())',
        ...unit(`${DB}/session-scope.test.ts`),
        fails: 'after a kit write that landed while the binding read was under way',
    },
    {
        id: 'session-org-rename',
        file: `${DB}/org-name.ts`,
        take: 'return renamed.finally(noteOrgWrite)',
        leave: 'return renamed',
        ...unit(`${DB}/session-scope.test.ts`),
        fails: 'after the kit writes an org row',
    },
    {
        id: 'session-org-time-zone',
        file: `${DB}/org-time-zone.ts`,
        take: 'return set.finally(noteOrgWrite)',
        leave: 'return set',
        ...unit(`${DB}/session-scope.test.ts`),
        fails: 'after the kit writes an org row',
    },
    {
        id: 'session-org-reset',
        file: `${DB}/session-scope.ts`,
        take: '    await db.ready()\n',
        leave: '',
        ...unit(`${DB}/session-scope.test.ts`),
        fails: 'a world reset during a request is answered from the new world',
    },
    {
        id: 'session-org-seed',
        file: `${DB}/seed.ts`,
        take: '        noteOrgWrite()\n',
        leave: '',
        ...unit(`${DB}/session-scope.test.ts`),
        fails: 'a world reset during a request is answered from the new world',
    },
    {
        id: 'cross-site-refused',
        file: `${SERVER}/cross-site.ts`,
        take: "if (site !== undefined && site !== 'same-origin' && site !== 'none' && !sibling) {",
        leave: 'if (false) {',
        ...unit(`${SERVER}/cross-site.test.ts`),
        fails: 'Sec-Fetch-Site cross-site is refused 403 on every mutating verb',
    },
    {
        id: 'json-only',
        file: `${SERVER}/cross-site.ts`,
        take: "if (method !== 'DELETE' && !body.types.has(mediaType(request.headers.get('content-type')))) {",
        leave: 'if (false) {',
        ...unit(`${SERVER}/cross-site.test.ts`),
        fails: 'a POST, PUT or PATCH sent as text/plain is refused 415',
    },
    {
        id: 'agreement-version-from-server',
        file: 'apps/showcase/src/app/api/agreements/accept/route.ts',
        take: 'agreementVersion: agreement.version,',
        leave: 'agreementVersion: 99,',
        suite: 'unit',
        project: 'showcase-routes',
        test: 'apps/showcase/src/app/api/agreements/accept/route.test.ts',
        fails: 'current version, whatever the body says',
    },
    {
        id: 'sweep-ticket-lock',
        file: 'apps/showcase/src/jobs/close-idle-tickets.ts',
        take: '.limit(BATCH)\n                    .forUpdate()',
        leave: '.limit(BATCH)',
        suite: 'contract',
        project: 'showcase',
        test: 'apps/showcase/tests/contract/close-idle-tickets.contract.test.ts',
        fails: 'reopened while the sweep waits on it stays open',
    },
    {
        id: 'job-kinds-a-person-may-start',
        file: 'apps/showcase/src/app/api/jobs/route.ts',
        take: "typeof kind !== 'string' || !startableJobKinds.includes(kind)",
        leave: "typeof kind !== 'string'",
        suite: 'unit',
        project: 'showcase-routes',
        test: 'apps/showcase/src/app/api/jobs/route.test.ts',
        fails: '400 for close-idle-tickets, which no person may start',
    },
    // ---- credentials ----
    {
        id: 'token-revoked',
        file: `${DB}/personal-tokens.ts`,
        take: ".where('token_hash', '=', hash)\n            .where('revoked_at', 'is', null)",
        leave: ".where('token_hash', '=', hash)",
        ...unit(`${SERVER}/personal-tokens.test.ts`),
        fails: 'another tenant, a revoked token',
    },
    {
        id: 'token-expired',
        file: `${DB}/personal-tokens.ts`,
        take: ".where('token_hash', '=', hash)\n            .where('revoked_at', 'is', null)\n            .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', family.currentTime())]))",
        leave: ".where('token_hash', '=', hash)\n            .where('revoked_at', 'is', null)",
        ...unit(`${SERVER}/personal-tokens.test.ts`),
        fails: 'records an expired token as expired',
    },
    {
        id: 'service-token-age',
        file: 'packages/kit/src/service-auth/verify.ts',
        take: 'maxTokenAge: Math.min(MAX_TOKEN_AGE, route.maxTokenAge),',
        leave: '',
        ...unit('packages/kit/src/service-auth/verify.test.ts'),
        fails: 'an iat older than 15m is rejected',
    },
    {
        id: 'webhook-secret',
        file: 'packages/kit/src/service-auth/webhook.ts',
        take: 'if (presented.length !== expectedBuf.length || !timingSafeEqual(presented, expectedBuf)) {',
        leave: 'if (presented.length !== expectedBuf.length) {',
        ...unit('packages/kit/src/service-auth/webhook.test.ts'),
        fails: 'a wrong secret of equal-ish length is rejected',
    },
    {
        id: 'second-factor-recent',
        file: `${SERVER}/second-factor.ts`,
        take: 'if (hasSecondFactor(user) && passedSecondFactor(user, maxAgeMinutes)) return',
        leave: 'if (hasSecondFactor(user)) return',
        ...unit(`${SERVER}/second-factor.test.ts`),
        fails: 'refuses an older one, with the age it asks for',
    },
    // ---- what the Data API driver asks about a statement ----
    {
        id: 'describe-one-statement',
        file: `${DB}/migrations/0047_describe_statement.ts`,
        take: "IF p_sql IS NULL OR pg_catalog.strpos(p_sql, ';') OPERATOR(pg_catalog.>) 0 THEN",
        leave: 'IF p_sql IS NULL THEN',
        ...describing,
        fails: 'what follows the semicolon does not run',
    },
    {
        id: 'describe-own-schema',
        file: 'packages/kit/src/adapters/real/rds-data-dialect.ts',
        take: 'if (transactionId && ownTypes) {',
        leave: 'if (false) {',
        ...describing,
        fails: 'it asks again about a column it has retyped',
    },
    // ---- the one-call read of one tenant ----
    {
        id: 'tenant-read-role',
        file: `${DB}/migrations/0048_tenant_read.ts`,
        take: '        SET role = app_user\n        AS $fn$',
        leave: '        AS $fn$',
        ...reading,
        fails: 'is clean as shipped, and the RLS coverage check needs no exception for it',
    },
    {
        id: 'tenant-read-scope',
        file: `${DB}/migrations/0048_tenant_read.ts`,
        take: "PERFORM pg_catalog.set_config('app.current_tenant', COALESCE(p_tenant, ''), true);",
        leave: '',
        ...reading,
        fails: 'reads what ordinary work reads, in its order',
    },
    {
        id: 'tenant-read-one-statement',
        file: `${DB}/migrations/0048_tenant_read.ts`,
        take: "IF p_sql IS NULL OR pg_catalog.strpos(p_sql, ';') OPERATOR(pg_catalog.>) 0 THEN",
        leave: 'IF p_sql IS NULL THEN',
        ...reading,
        fails: 'fails a second statement, and leaves nothing on the connection',
    },
    {
        id: 'tenant-read-asks-the-catalog',
        file: 'packages/kit/src/adapters/real/rds-data-dialect.ts',
        take: ' || (await this.mayReadTenants())',
        leave: '',
        ...reading,
        fails: 'a value that says the function is missing is not believed',
    },
    {
        id: 'tenant-read-login-only',
        file: `${DB}/migrations/0048_tenant_read.ts`,
        take: 'REVOKE EXECUTE ON FUNCTION public.sssb_tenant_read(text, text, jsonb) FROM PUBLIC, app_user',
        leave: 'SELECT 1',
        ...reading,
        fails: 'is clean as shipped, and the RLS coverage check needs no exception for it',
    },
    {
        id: 'tenant-read-writes-nothing',
        file: `${DB}/migrations/0048_tenant_read.ts`,
        take: "PERFORM pg_catalog.set_config('transaction_read_only', 'on', true);",
        leave: '',
        ...reading,
        fails: 'on the Data API refuses a function that writes',
    },
    {
        id: 'tenant-read-restores-tenant',
        file: `${DB}/migrations/0048_tenant_read.ts`,
        take: "PERFORM pg_catalog.set_config('app.current_tenant', COALESCE(v_tenant_before, ''), true);",
        leave: '',
        ...reading,
        fails: 'in a longer transaction it puts back the role, the tenant and the parameters',
    },
    {
        id: 'tenant-read-outside-transactions',
        file: 'packages/kit/src/adapters/real/rds-data-dialect.ts',
        take: 'if (conn.transactionId) {',
        leave: 'if (false) {',
        ...reading,
        fails: 'refuses a one-call read on a connection with a transaction open',
    },
    {
        id: 'migration-filtered-statement',
        file: `${DB}/migration-row-security.ts`,
        take: 'await refusing(db, name,',
        leave: 'await ((_db, _name, _direction, run) => run())(db, name,',
        ...migrating,
        fails: "a backfill that reaches no row as a deployment's owner",
    },
    {
        id: 'migration-filtered-down',
        file: `${DB}/owner-pass.ts`,
        take: 'await refuseFilteredDowns(ownerDb, registry, exceptions)',
        leave: '',
        ...migrating,
        fails: 'a DELETE in a down',
    },
    {
        id: 'read-only-work-writes-nothing',
        file: `${DB}/with-tenant.ts`,
        take: "readOnly ? sql`, set_config('transaction_read_only', 'on', true)` : sql``",
        leave: 'sql``',
        ...reading,
        fails: 'on pg refuses a function that writes',
    },
    // ---- what the server may reach ----
    {
        id: 'webhook-target-public',
        file: `${SERVER}/webhook-target.ts`,
        take: '!addresses.every((answer) => isPublicAddress(answer.address))',
        leave: '!addresses.some((answer) => isPublicAddress(answer.address))',
        ...unit(`${SERVER}/webhook-target.test.ts`),
        fails: 'one private answer among public ones refuses the host',
    },
]
