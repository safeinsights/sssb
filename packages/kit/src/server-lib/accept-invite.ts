import { db } from '../adapters/index'
import { listAgreementsForTenant, recordAcceptance } from '../db/agreements'
import { tenantIdForSlug } from '../db/tenant-lookup'

/**
 * What an app's simulated accept-invitation route shares (`src/app/api/auth/accept-invite/route.ts` in the generated
 * app): reading the request and the clickwrap on join. The route itself stays the app's, as the guide says of every
 * simulated-only route: it opens with the simulated-mode 404, and calls the fake identity provider's `acceptInvite`
 * (`@sssb/kit/adapters/fake/auth`), the call the authorization scan's exemption for that path names. In real mode the
 * route never runs: the identity provider's own ticket sign-up accepts (`@sssb/kit/adapters/real/accept-invite-form`).
 */

/** The auth port's display-name limit, as the profile route holds it. */
const MAX_NAME_LENGTH = 256

/** What the accept page posts, checked: the invitation's id, and the name (and locale) the new person starts with. */
export interface AcceptInviteRequest {
    inviteId: string
    profile: { name: string; locale?: string }
}

/**
 * The accept page's body as `acceptInvite` takes it, or null for a body to answer 400: an invitation id, and a name
 * that is a non-blank string of at most 256 characters (it is shown to every member of the team), and a locale, if
 * any, that is a string. Whether the invitation exists, and whether the name is one a profile may hold, is
 * `acceptInvite`'s to refuse.
 */
export function acceptInviteRequest(body: Record<string, unknown>): AcceptInviteRequest | null {
    const { inviteId, name, locale } = body
    if (typeof inviteId !== 'string' || typeof name !== 'string') return null
    if (name.trim() === '' || name.length > MAX_NAME_LENGTH) return null
    if (locale !== undefined && typeof locale !== 'string') return null
    return { inviteId, profile: locale === undefined ? { name } : { name, locale } }
}

/**
 * Clickwrap on join: accepting an invitation records the person's acceptance of their tenant's current agreements,
 * so whoever just joined is not stopped at once by an access gate they accepted by joining. A later version re-arms the
 * gate for them as for everyone. Not audited: accepting an invitation is outside the audit trail
 * (`@sssb/kit/db/audit`). In real mode a person who joins through the provider meets the gate's interstitial instead.
 */
export async function recordJoinAcceptances(joined: { id: string; tenantSlug: string }): Promise<void> {
    const tenantId = await tenantIdForSlug(db, joined.tenantSlug)
    if (!tenantId) return
    for (const agreement of await listAgreementsForTenant(db, tenantId)) {
        await recordAcceptance(db, {
            tenantId,
            agreementId: agreement.id,
            agreementVersion: agreement.version,
            userId: joined.id,
            metadata: { via: 'invite' },
        })
    }
}
