import { createPublicKey } from 'node:crypto'
import { clerkMiddleware } from '@clerk/nextjs/server'
import { NextRequest, type NextFetchEvent, type NextProxy } from 'next/server'
import { AUTHORIZED_PARTIES_UNSET, authorizedPartiesRequired, clerkAuthorizedParties } from './clerk-authorized-parties'

/**
 * Real mode's half of `withAuthProxy` (../proxy.ts): the app's proxy run inside Clerk's `clerkMiddleware`, which the
 * Clerk auth adapter (./auth.ts) needs. Clerk's `auth()` and `currentUser()` refuse to run in a request its middleware
 * did not see, in a page or an API route alike, so without this every real sign-in fails. Clerk runs on every request
 * the proxy sees, and on every one that goes on to a route of this app it writes its own `x-clerk-auth-*` request
 * headers over any a client sent (`decorateRequest` in @clerk/nextjs; a redirect or a rewrite to another origin it
 * leaves alone).
 *
 * It protects no route itself: each route's own `authorize()` does. Clerk reads `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`
 * and `CLERK_SECRET_KEY` from the environment itself, the same ones the auth adapter needs. Clerk may answer a request
 * itself (its handshake redirect) without calling the app's proxy.
 *
 * Two kinds of request would make Clerk's middleware call Clerk's API before the app's proxy runs, at a caller's
 * choosing:
 * - A token in `Authorization`. Clerk accepts any kind of token there and verifies its machine tokens (`ak_`, `mt_`,
 *   `oat_`) through its API on every request. SSSB signs its users in by Clerk's session cookie and never sends a Clerk
 *   token in a header; its machine credentials are its own (the webhook secret, service callers' JWTs), checked by the route.
 *   So Clerk is shown the request without its `Authorization` header (`shownToClerk`), and the app's proxy and
 *   the route still get it (`keepAuthorization`).
 * - A session token whose key id Clerk has not cached, which makes Clerk fetch its signing keys. `CLERK_JWT_KEY` stops
 *   that: Clerk does not read it from the environment, so it is passed on here as `jwtKey`, and Clerk then verifies
 *   every session token locally.
 *
 * A third is still open: a handshake nonce in the query string, or on a live instance in its cookie, which Clerk
 * exchanges at its API whatever it holds (safeinsights/sssb#1281).
 *
 * `CLERK_AUTHORIZED_PARTIES`, the app's own origins, is passed on as `authorizedParties` the same way (Clerk does not
 * read it from the environment either), and refused at once if it is malformed, or unset under NODE_ENV=production
 * (./clerk-authorized-parties.ts). With it, Clerk refuses a session token minted for any other origin, or naming none. This is the one place SSSB verifies a
 * Clerk session token: the auth adapter's `auth()` and `currentUser()` (./auth.ts) read what this middleware decided,
 * from the request headers it writes over any a client sent, and do not verify the token again.
 *
 * On a development instance (a `pk_test_` key) Clerk is also shown the request without another instance's handshake
 * cookies (`withoutHandshakeCookies`, safeinsights/sssb#1275).
 */
export function withClerk(
    proxy: NextProxy,
): (request: NextRequest, event: NextFetchEvent) => Promise<Response | null | undefined | void> {
    const jwtKey = clerkJwtKey(process.env['CLERK_JWT_KEY'])
    const authorizedParties = clerkAuthorizedParties(process.env['CLERK_AUTHORIZED_PARTIES'])
    // `process.env.NODE_ENV` as Next inlines it into the proxy's bundle: `production` in every build it serves.
    if (authorizedParties === undefined && authorizedPartiesRequired(process.env.NODE_ENV)) {
        throw new Error(AUTHORIZED_PARTIES_UNSET)
    }
    const development = (process.env['NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY'] ?? '').startsWith('pk_test_')
    // Clerk hands its handler the request it was given, which may be the copy: the app's proxy gets the original. What
    // the handler learns (whether the app's proxy listed the headers to forward) decides whether Authorization is put
    // back.
    const requests = new WeakMap<NextRequest, { original: NextRequest; proxyListed: boolean }>()
    const clerk = clerkMiddleware(
        async (_auth, request, event) => {
            const state = requests.get(request)
            if (!state) throw new Error("Clerk's middleware handed its handler a request it was not given")
            const response = await proxy(state.original, event)
            state.proxyListed = Boolean(response?.headers.get(OVERRIDE))
            return response
        },
        { ...(jwtKey && { jwtKey }), ...(authorizedParties && { authorizedParties }) },
    )
    return async (request, event) => {
        const authorization = request.headers.get('authorization')
        const shown = shownToClerk(request, development)
        const state = { original: request, proxyListed: false }
        requests.set(shown, state)
        const response = await clerk(shown, event)
        return authorization === null || state.proxyListed ? response : keepAuthorization(response, authorization)
    }
}

/**
 * The request as Clerk is shown it: no `Authorization` header and, on a development instance, no handshake cookies. The
 * request itself when it has neither. Otherwise a copy with no body: Clerk reads a body only in its Frontend API proxy
 * (`frontendApiProxy`, or a production key on a `.vercel.app` host), which SSSB does not use.
 */
function shownToClerk(request: NextRequest, development: boolean): NextRequest {
    const sent = request.headers.get('cookie')
    const cookie = development && sent !== null ? withoutHandshakeCookies(sent) : sent
    if (cookie === sent && !request.headers.has('authorization')) return request
    const headers = new Headers(request.headers)
    headers.delete('authorization')
    if (cookie !== sent) {
        if (cookie) headers.set('cookie', cookie)
        else headers.delete('cookie')
    }
    return new NextRequest(request.url, { method: request.method, headers })
}

const HANDSHAKE_COOKIE = /^[ \t]*__clerk_handshake(?:_nonce)?[ \t]*=/

/**
 * A `Cookie` header less Clerk's two handshake cookies, every other cookie byte for byte as it was sent.
 *
 * A live instance hands its handshake back in these cookies, set on its parent domain, so a browser sends them to a
 * development instance on a subdomain too, and their names say nothing of whose they are. Clerk's middleware reads them
 * for either kind of instance. On a development one it throws for a token it cannot verify (a 500 on every page), and for
 * a nonce it calls Clerk's API and redirects to the same address, for as long as the cookie is there. A development
 * instance's own handshake comes back in the query string (`resolveHandshake` in @clerk/backend 3.41, and the comment in
 * its source on `handleTokenVerificationErrorInDevelopment`), which is left alone, so it loses nothing; and one that
 * Clerk cannot verify still throws, since that usually means a wrong pair of keys.
 *
 * The route is not sent them either, unless the app's proxy lists its own request headers: Clerk forwards the request it
 * was shown, and nothing that reads the session behind the proxy reads them.
 */
function withoutHandshakeCookies(cookie: string): string {
    // As Clerk's own parser reads it (the `cookie` package): a pair ends at any semicolon, quoted or not, needs an `=`,
    // and has spaces and tabs trimmed from its name.
    return cookie
        .split(';')
        .filter((pair) => !HANDSHAKE_COOKIE.test(pair))
        .join(';')
}

const OVERRIDE = 'x-middleware-override-headers'

/**
 * Next forwards a request with the headers a proxy's response lists in `x-middleware-override-headers` (each value in
 * `x-middleware-request-<name>`), when there is that list. Clerk builds it from the request it was shown when the app's
 * proxy did not (the caller checks that), which would drop `Authorization` on its way to the route: put it back. A
 * list the app's proxy built is its own, `Authorization` left out on purpose included.
 */
function keepAuthorization<T extends Response | null | undefined | void>(response: T, authorization: string): T {
    const listed = response?.headers.get(OVERRIDE)
    if (response && listed && !listed.split(',').includes('authorization')) {
        response.headers.set(OVERRIDE, `${listed},authorization`)
        response.headers.set('x-middleware-request-authorization', authorization)
    }
    return response
}

/**
 * The PEM public key, as a secret store or a one-line environment value often holds it (`\n` escapes, surrounding
 * space) made into the PEM Clerk parses; and refused at once if it is not the kind Clerk can read (a 2048-bit RSA
 * public key in SPKI PEM, whose fixed prefix Clerk strips as text), since Clerk would otherwise fail every session check
 * with it and sign everyone out.
 */
function clerkJwtKey(value: string | undefined): string | undefined {
    const pem = value?.replace(/\\n/g, '\n').trim()
    if (!pem) return undefined
    if (!isClerkReadableKey(pem)) {
        throw new Error(
            'CLERK_JWT_KEY is not a 2048-bit RSA public key in PEM: set it to the JWT public key from Clerk, or unset it',
        )
    }
    return pem
}

function isClerkReadableKey(pem: string): boolean {
    try {
        const key = createPublicKey(pem)
        return (
            pem.startsWith('-----BEGIN PUBLIC KEY-----') &&
            key.asymmetricKeyType === 'rsa' &&
            key.asymmetricKeyDetails?.modulusLength === 2048
        )
    } catch {
        return false
    }
}
