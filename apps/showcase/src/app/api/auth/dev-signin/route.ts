import { devSignIn } from '@sssb/kit/adapters/fake/auth'
import { isSimulated } from '@sssb/kit/adapters/index'
import { readJsonObject, withPortErrors } from '../../respond'

/** The longest code read: far past a backup code and its separators. */
const MAX_CODE_LENGTH = 64

/**
 * Simulated-mode sign-in as a seeded person: `{ personId }`, and for a person who has set up a second factor, again
 * with the code, `{ personId, code, kind }` (`kind` is `'authenticator'` or `'backup'`). 200 `{ ok: true }` once the
 * person is signed in. Anything else is not a 2xx, so a picker that knows no second step shows a refusal: 401
 * `{ status: 'needs-second-factor', factors }` when a code is needed, 401 `{ status: 'refused', reason }` for a code
 * that was not taken, 429 for too many wrong codes. Whether a code is needed is the fake identity provider's decision
 * (`devSignIn`), never this route's.
 */
export async function POST(request: Request): Promise<Response> {
    if (!isSimulated) return Response.json({ error: 'not found' }, { status: 404 })
    return withPortErrors(request, async () => {
        const { personId, code, kind } = await readJsonObject(request)
        if (typeof personId !== 'string' || !personId)
            return Response.json({ error: 'invalid-payload' }, { status: 400 })
        const badCode = code !== undefined && (typeof code !== 'string' || !code || code.length > MAX_CODE_LENGTH)
        const badKind = kind !== undefined && kind !== 'authenticator' && kind !== 'backup'
        if (badCode || badKind || (code === undefined && kind !== undefined))
            return Response.json({ error: 'invalid-payload' }, { status: 400 })
        const result =
            typeof code === 'string'
                ? await devSignIn(personId, kind === undefined ? { code } : { code, kind })
                : await devSignIn(personId)
        if (result.status === 'complete') return Response.json({ ok: true })
        const tooMany = result.status === 'refused' && result.reason === 'too-many-attempts'
        return Response.json(result, { status: tooMany ? 429 : 401 })
    })
}
