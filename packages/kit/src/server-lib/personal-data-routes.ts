import { personalData } from '@sssb/app-config/personal-data'
import { auth, db, erasureLog, storageInUse } from '../adapters/index'
import { abilityActorFromUser } from '../authz/authorize'
import { defineAbilitiesFor } from '../core/abilities'
import type { PersonalDataSelfView } from '../core/personal-data-view'
import { listPersonalDataRequestsOfPerson, type PersonalDataRequest } from '../db/personal-data'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthUser } from '../ports/auth'
import type { PersonalDataActor, PersonalDataDeps } from './personal-data'
import { buildSelfView } from './personal-data-views'

/**
 * What an app's personal-data routes share (safeinsights/sssb#101, ADR-0016 decision 8): the dependencies the request
 * service takes, the session's tenant and org, and the person's own view. Server-only (it reads the adapter registry),
 * so a route imports it and a screen never does.
 *
 * It AUTHORIZES NOTHING. A route calls `authorize(...)` from `@sssb/kit/authz/authorize` on its own path, then the
 * service (`@sssb/kit/server-lib/personal-data`): the service functions take an actor the route has already authorized.
 */

/**
 * The service's dependencies from the adapter registry. `notify` is built when a notice goes out (a hold announced to the
 * operators and team admins), `storage` is null where the app declared storage `none`, and `erasureLog` is the replay's
 * (`@sssb/kit/adapters/index`). A route runs no request itself (the scheduled tick's drain does), so nothing else is
 * needed here.
 */
export function personalDataDeps(): PersonalDataDeps {
    return {
        db,
        auth,
        storage: storageInUse,
        erasureLog,
        notify: async () => (await import('./notify-deps')).makeNotifyDeps(),
    }
}

/** The signed-in person as the service's actor: a session, which is what its abilities were judged on. */
export function sessionActor(user: AuthUser): PersonalDataActor {
    return { userId: user.id, credential: { kind: 'session', id: null } }
}

/** The session's tenant and active org as ids, or null when either no longer exists (a route answers 404). */
export async function sessionScope(user: AuthUser): Promise<{ tenantId: string; orgId: string } | null> {
    const tenantId = await tenantIdForSlug(db, user.tenantSlug)
    if (!tenantId) return null
    const orgId = await orgIdForSlug(db, tenantId, user.orgSlug)
    return orgId ? { tenantId, orgId } : null
}

/**
 * Whether the signed-in person may cancel `request` (the ability rule: an erasure they started themselves, while it is
 * `requested` or `held`), for the screen's button. The cancel route authorizes again.
 */
export function personMayCancel(user: AuthUser, orgId: string, request: PersonalDataRequest): boolean {
    return defineAbilitiesFor(abilityActorFromUser(user, orgId)).can('cancel', {
        type: 'PersonalDataRequest',
        orgId,
        ...(request.subjectUserId !== null && { ownerId: request.subjectUserId }),
        requestedBy: request.requestedBy,
        requestState: request.state,
    })
}

/** The signed-in person's own "Your data" view: their open erasure, their latest copy, and what the app offers them. */
export async function selfViewFor(
    user: AuthUser,
    scope: { tenantId: string; orgId: string },
    now?: Date,
): Promise<PersonalDataSelfView> {
    const requests = await listPersonalDataRequestsOfPerson(db, scope.tenantId, user.id)
    return buildSelfView({
        email: user.email,
        policy: personalData.policy,
        hasStorage: storageInUse !== null,
        requests,
        mayCancel: (request) => personMayCancel(user, scope.orgId, request),
        ...(now && { now }),
    })
}
