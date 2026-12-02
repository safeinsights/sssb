import { auth, db } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import type { PersonalDataPersonFound } from '@sssb/kit/core/personal-data-view'
import { listPersonalDataRequestsOfPerson, OPEN_PERSONAL_DATA_REQUEST_STATES } from '@sssb/kit/db/personal-data'
import { personalDataDeps, sessionScope } from '@sssb/kit/server-lib/personal-data-routes'
import { readJsonObject, withPortErrors } from '../../respond'

/**
 * An operator finds a person by an address, to ask for their copy or start their erasure. The provider's own lookup, in
 * this tenant only (an account of another tenant is not found); an address two accounts share is 409. Only the
 * operators may ask: it is a search of the tenant's people by address.
 */
export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const { email } = await readJsonObject(request)
        const scope = await sessionScope(user)
        if (!scope) return Response.json({ error: 'unknown org' }, { status: 404 })
        authorize(user, scope.orgId, 'read', { type: 'PersonalDataRequest', orgId: scope.orgId })
        if (typeof email !== 'string' || !email.includes('@')) {
            return Response.json({ error: 'invalid-payload' }, { status: 400 })
        }
        let account
        try {
            account = await personalDataDeps().auth.findAccount(user.tenantSlug, { email: email.trim() })
        } catch (error) {
            // Two accounts of the tenant hold the address, which the port refuses to choose between: the operator finds
            // the person by id instead. Any other failure (the provider down, the database waking) keeps its own answer.
            if (!(
                error instanceof Error &&
                error.constructor === Error &&
                /more than one account/.test(error.message)
            )) {
                throw error
            }
            return Response.json({ error: 'ambiguous' }, { status: 409 })
        }
        if (!account) return Response.json({ error: 'not found' }, { status: 404 })
        const own = await listPersonalDataRequestsOfPerson(db, scope.tenantId, account.id)
        const open = (kind: 'erase' | 'export') =>
            own.some(
                (r) => r.kind === kind && (OPEN_PERSONAL_DATA_REQUEST_STATES as readonly string[]).includes(r.state),
            )
        const found: PersonalDataPersonFound = {
            userId: account.id,
            name: account.name,
            emails: account.emails,
            openErase: open('erase'),
            openExport: open('export'),
        }
        return Response.json({ found })
    })
}
