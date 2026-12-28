import { type DirectoryEntry, type DirectoryScope, PEOPLE_DIRECTORY_MAX_IDS } from '../core/people-directory'
import { personIds } from '../core/person-ids'
import type { DbPort } from '../ports/db'
import { textValue, uuidValue } from './typed-value'

/**
 * The people directory's reads and writes (`people_directory`, migration 0028, safeinsights/sssb#474), each inside
 * `withTenant`, each filtering `tenant_id` explicitly as well as through the policy. Internal: the directory's
 * strategies (../adapters/people-directory.ts) are the only callers.
 */

/** The furthest ahead of the database's clock a write's deadline may be (writes are given two minutes). */
const DEADLINE_LEAD_MAX_MS = 3 * 60 * 1_000

/** One sighting of a person in a team, from their own session. */
export interface Sighting {
    tenantId: string
    orgId: string
    userId: string
    /** The team's provider binding now, or null under a fixed org source. */
    providerOrgId: string | null
    /** At most 200 characters, or null. */
    name: string | null
    /** Their primary address only while verified, else null. */
    email: string | null
}

/**
 * Records a sighting, in ONE statement: the person's row in the team is created, or its name, address and binding
 * replaced and its last sighting moved to now, never back (`GREATEST`, so a stored sighting ahead of the database's
 * clock cannot fail the row's CHECK for good). Both instants are the database's own, never the server's clock.
 *
 * It writes nothing, and returns false:
 * - while an erasure of the person in the tenant is running or settling: a session that outlives the erasure's start
 *   must not put back what it deletes (its settle pass removes a write that committed just before it);
 * - once `deadline` has passed by the database's clock (`clock_timestamp()`): a sighting held up past it (a server
 *   function frozen mid-write, say) is stale, and could otherwise land after an erasure has finished; nor when the
 *   deadline is more than three minutes ahead of that clock, so a server clock running ahead cannot stretch it.
 *
 * The same statement sets `idle_in_transaction_session_timeout` for its own transaction, so a transaction left open
 * after it (the function frozen before its commit) is ended by the server within seconds, well before any settle pass.
 *
 * Every parameter is cast, so that the RDS Data API driver need not ask their types on a new server, while a request waits.
 */
export async function recordSighting(db: DbPort, sighting: Sighting, deadline: Date): Promise<boolean> {
    const { tenantId, orgId, userId } = sighting
    return db.withTenant(tenantId, async (trx) => {
        const source = trx
            .selectNoFrom((eb) => [
                eb.cast<string>(eb.val(tenantId), 'uuid').as('tenant_id'),
                eb.cast<string>(eb.val(orgId), 'uuid').as('org_id'),
                eb.cast<string>(eb.val(userId), 'text').as('user_id'),
                eb.cast<string | null>(eb.val(sighting.providerOrgId), 'text').as('provider_org_id'),
                eb.cast<string | null>(eb.val(sighting.name), 'text').as('name'),
                eb.cast<string | null>(eb.val(sighting.email), 'text').as('email'),
            ])
            .where(({ not, exists, selectFrom }) =>
                not(
                    exists(
                        selectFrom('personal_data_requests')
                            .select('id')
                            .where((eb) => eb('tenant_id', '=', uuidValue(eb, tenantId)))
                            .where((eb) => eb('kind', '=', textValue(eb, 'erase')))
                            .where((eb) => eb('state', 'in', [textValue(eb, 'running'), textValue(eb, 'settling')]))
                            .where((eb) => eb('subject_user_id', '=', textValue(eb, userId))),
                    ),
                ),
            )
            // Not past the deadline, and the deadline not further ahead than a write is ever given: a server clock running
            // ahead of the database's cannot stretch the window.
            .where((eb) => eb(eb.fn('clock_timestamp'), '<', eb.cast(eb.val(deadline.toISOString()), 'timestamptz')))
            .where((eb) =>
                eb(
                    eb.fn('clock_timestamp'),
                    '>',
                    eb.cast(eb.val(new Date(deadline.getTime() - DEADLINE_LEAD_MAX_MS).toISOString()), 'timestamptz'),
                ),
            )
            .where((eb) =>
                eb(
                    eb.fn('set_config', [
                        textValue(eb, 'idle_in_transaction_session_timeout'),
                        textValue(eb, '10s'),
                        eb.lit(true),
                    ]),
                    'is not',
                    null,
                ),
            )
        const result = await trx
            .insertInto('people_directory')
            .columns(['tenant_id', 'org_id', 'user_id', 'provider_org_id', 'name', 'email'])
            .expression(source)
            .onConflict((oc) =>
                oc.columns(['tenant_id', 'org_id', 'user_id']).doUpdateSet((eb) => ({
                    name: eb.ref('excluded.name'),
                    email: eb.ref('excluded.email'),
                    provider_org_id: eb.ref('excluded.provider_org_id'),
                    last_seen_at: eb.fn('greatest', [
                        eb.ref('people_directory.last_seen_at'),
                        eb.ref('excluded.last_seen_at'),
                    ]),
                })),
            )
            .executeTakeFirst()
        return Number(result.numInsertedOrUpdatedRows ?? 0) > 0
    })
}

/**
 * The entries for `ids` in the scope's team, recorded under the team's binding now: by id only, at most
 * {@link PEOPLE_DIRECTORY_MAX_IDS} (more throws: a caller asks about a page of rows, never the tenant's people). An id
 * holding a `:` is never asked, since no row can hold one (migration 0028's CHECK).
 */
export async function readDirectory(
    db: DbPort,
    scope: DirectoryScope,
    ids: readonly string[],
): Promise<Map<string, DirectoryEntry>> {
    const rows = await rowsFor(db, scope, ids)
    return new Map(rows.map((row) => [row.user_id, { id: row.user_id, name: row.name, email: row.email }]))
}

/**
 * When each of `ids` was last recorded in the scope's team: the same rows {@link readDirectory} names from, so a
 * sighting is answered only where a name would be. Kept apart from `DirectoryEntry`, a published type for the names an
 * app shows.
 */
export async function readSightings(
    db: DbPort,
    scope: DirectoryScope,
    ids: readonly string[],
): Promise<Map<string, Date>> {
    const rows = await rowsFor(db, scope, ids)
    return new Map(rows.map((row) => [row.user_id, new Date(row.last_seen_at)]))
}

/** The rows both reads answer from: the one filter on team, binding and id. */
async function rowsFor(db: DbPort, scope: DirectoryScope, ids: readonly string[]) {
    if (ids.length > PEOPLE_DIRECTORY_MAX_IDS) {
        throw new Error(`a people directory lookup takes at most ${PEOPLE_DIRECTORY_MAX_IDS} ids (got ${ids.length})`)
    }
    const wanted = personIds(ids)
    if (wanted.length === 0) return []
    return db.withTenant(
        scope.tenantId,
        (trx) =>
            trx
                .selectFrom('people_directory')
                .select(['user_id', 'name', 'email', 'last_seen_at'])
                .where('tenant_id', '=', scope.tenantId)
                .where('org_id', '=', scope.orgId)
                .where('user_id', 'in', wanted)
                .where((eb) =>
                    scope.providerOrgId === null
                        ? eb('provider_org_id', 'is', null)
                        : eb('provider_org_id', '=', scope.providerOrgId),
                )
                .execute(),
        { readOnly: true },
    )
}
