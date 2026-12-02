import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { APP_SLUG } from '@sssb/app-config/identity'
import type { SeedPerson } from '@sssb/app-config/seed'
import { SignJWT } from 'jose'
import { cookies } from 'next/headers'
import { writeFileAtomicSync } from './atomic-write'
import { dataDir } from './data-dir'
import { readSimulatorState, writeViewpointCookie } from './simulator'

/**
 * The fake identity provider's session cookie: how a simulated sign-in is written, shared by the checked sign-in
 * (`devSignIn` in ./auth.ts), the simulated world's own controls (./world-sign-in.ts), and the session changes of
 * ./auth.ts that sign in no existing person without a session (`acceptInvite`, a person who did not exist before;
 * `setActiveOrg`, the session's own person). INTERNAL: no `exports` entry, so an app writes a session only through
 * those exported functions and a demo preset's replay (`@sssb/kit/server-lib/demo-presets`), never directly.
 */
export const SESSION_COOKIE = `${APP_SLUG}_session`
export const SESSION_ISSUER = `${APP_SLUG}-fake-auth`

/** Stable per-checkout signing secret so dev sessions survive restarts. Never used in real mode. */
export function sessionSecret(): Uint8Array {
    const file = path.join(dataDir('auth'), 'dev-secret')
    if (!existsSync(file)) writeFileAtomicSync(file, randomBytes(32).toString('hex'), { mode: 0o600 })
    return new TextEncoder().encode(readFileSync(file, 'utf8'))
}

/**
 * Resolve the person's membership for `activeOrgSlug`, falling back to their first membership when
 * the slug isn't (or is no longer) one they belong to; undefined for a person with no membership at all.
 */
export function resolveMembership(person: SeedPerson, activeOrgSlug: string) {
    return person.memberships.find((m) => m.orgSlug === activeOrgSlug) ?? person.memberships[0]
}

export async function writeSession(personId: string, orgSlug: string): Promise<void> {
    const token = await new SignJWT({ org: orgSlug })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(personId)
        .setIssuer(SESSION_ISSUER)
        .setIssuedAt()
        .setExpirationTime('7d')
        .sign(sessionSecret())
    const jar = await cookies()
    jar.set(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/' })
}

/**
 * Signs `person` in, with NO check of any kind: the caller has already decided they may be. Restores the person's
 * remembered active org (Simulator continuity) when it's still one they belong to, else falls back to their first
 * membership; also sets the viewpoint cookie so the Simulator panel's "whose world am I looking at" follows this
 * sign-in. (Cross-tenant hopping is picking a person whose home tenant differs: the person IS the site you're
 * inhabiting.)
 */
export async function startSession(person: SeedPerson): Promise<void> {
    const remembered = readSimulatorState().people[`person:${person.id}`]?.activeOrgSlug
    const orgSlug = resolveMembership(person, remembered ?? '')?.orgSlug ?? ''
    await writeSession(person.id, orgSlug)
    await writeViewpointCookie(`person:${person.id}`)
}
