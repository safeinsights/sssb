import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { APP_SLUG } from '@sssb/app-config/identity'
import { findOrg, people, type SeedPerson } from '@sssb/app-config/seed'
import { jwtVerify, SignJWT } from 'jose'
import { cookies } from 'next/headers'
import { LOCALES, type Locale } from '../../core/locale'
import { isRestricted, isRole, type Role } from '../../core/roles'
import type {
    AuthPort,
    AuthUser,
    CreatedInvite,
    InviteInput,
    Membership,
    MemberStanding,
    OrgRef,
    ProfileUpdate,
} from '../../ports/auth'
import { AuthRequiredError, ForbiddenError } from '../../ports/errors'
import { authSettings } from '../auth-tenancy'
import {
    accountMethods,
    type ProviderAccountRecord,
    type ProviderAccounts,
    type ProviderIdentitySource,
} from '../configured-auth'
import { writeFileAtomicSync, writeJsonAtomic, writeJsonAtomicSync } from './atomic-write'
import { forgetActiveOrg, forgetPerson, readSimulatorState, updatePersonState, writeViewpointCookie } from './simulator'
import { dataDir } from './data-dir'

const COOKIE_NAME = `${APP_SLUG}_session`
const ISSUER = `${APP_SLUG}-fake-auth`

/** Stable per-checkout signing secret so dev sessions survive restarts. Never used in real mode. */
function secret(): Uint8Array {
    const file = path.join(dataDir('auth'), 'dev-secret')
    if (!existsSync(file)) writeFileAtomicSync(file, randomBytes(32).toString('hex'), { mode: 0o600 })
    return new TextEncoder().encode(readFileSync(file, 'utf8'))
}

interface ProfileOverride {
    name?: string
    locale?: Locale
}

function overridesFile(): string {
    return path.join(dataDir('auth'), 'profile-overrides.json')
}

function readOverrides(): Record<string, ProfileOverride> {
    const file = overridesFile()
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, ProfileOverride>) : {}
}

export interface StoredInvite {
    id: string
    email: string
    role: Role
    orgSlug: string
    invitedAt: string
}

function invitesFile(): string {
    return path.join(dataDir('auth'), 'invites.json')
}

export function readInvites(): StoredInvite[] {
    const file = invitesFile()
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as StoredInvite[]) : []
}

/** Simulated-mode-only lookup used by the Simulator APIs and the accept-invite page (NOT part of AuthPort). */
export function findInvite(id: string): StoredInvite | undefined {
    return readInvites().find((invite) => invite.id === id)
}

function peopleFile(): string {
    return path.join(dataDir('auth'), 'people.json')
}

/**
 * Overlay of people created by acceptInvite (simulated-mode-only, NOT part of AuthPort): every seed
 * person is static, but an accepted invite needs somewhere durable to live across restarts, so
 * this is the same read-a-JSON-array-or-default-empty pattern as invites.json.
 */
function listDynamicPeople(): SeedPerson[] {
    const file = peopleFile()
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as SeedPerson[]) : []
}

/**
 * What personal-data requests have done to the simulated world's accounts (ADR-0016), as an overlay, since a seed
 * person is static: `deleted`, the accounts an erasure deleted (`AUTH_ACCOUNT_ERASURE=delete`), gone from every list
 * and every session; `leftOrgs`, the orgs an erasure removed a kept account from. Under `auth/`, so a world reset wipes
 * it with the rest of the world's people; a Snapshot neither saves nor restores it, as a database's backup leaves the
 * identity provider (`RESTORE_KEPT_AUTH_FILES`, ./simulator-admin.ts).
 */
interface ErasureOverlay {
    deleted: string[]
    leftOrgs: Record<string, string[]>
}

function erasureFile(): string {
    return path.join(dataDir('auth'), 'erasure.json')
}

function readErasure(): ErasureOverlay {
    const file = erasureFile()
    if (!existsSync(file)) return { deleted: [], leftOrgs: {} }
    const stored = JSON.parse(readFileSync(file, 'utf8')) as Partial<ErasureOverlay>
    return { deleted: stored.deleted ?? [], leftOrgs: stored.leftOrgs ?? {} }
}

/** Seed + dynamic people as one list — the sign-in picker, Simulator People, and every person
 *  lookup below all need "everyone who can sign in", not just the static seed. A deleted account is in no list, and an
 *  account an erasure removed from an org has no membership of it. */
export function listAllPeople(): SeedPerson[] {
    const { deleted, leftOrgs } = readErasure()
    return [...people, ...listDynamicPeople()]
        .filter((person) => !deleted.includes(person.id))
        .map((person) => {
            const left = leftOrgs[person.id]
            return left
                ? { ...person, memberships: person.memberships.filter((m) => !left.includes(m.orgSlug)) }
                : person
        })
}

function findPerson(id: string | undefined): SeedPerson | undefined {
    return id ? listAllPeople().find((p) => p.id === id) : undefined
}

/**
 * Simulated-mode-only locale lookup (NOT part of AuthPort) — the notification fan-out's `resolveLocale`
 * enrichment, and the job context's (`JobContext.resolveLocale`, which the simulated runner fills, so the
 * digest email follows it too), so a recipient's email/SMS render in their language. Honours a
 * profile-override locale first, then the person's seed locale; undefined for an unknown id (callers then
 * fall back to the app default). Real mode has no analog (Clerk memberships carry no locale), so this
 * stays fake-only and behind those optional dependencies.
 */
export function personLocale(userId: string): Locale | undefined {
    const person = findPerson(userId)
    if (!person) return undefined
    return readOverrides()[person.id]?.locale ?? person.locale
}

/**
 * Resolve the person's membership for `activeOrgSlug`, falling back to their first membership when
 * the slug isn't (or is no longer) one they belong to; undefined for a person with no membership at all.
 */
function resolveMembership(person: SeedPerson, activeOrgSlug: string) {
    return person.memberships.find((m) => m.orgSlug === activeOrgSlug) ?? person.memberships[0]
}

/**
 * A person with no membership (a seed person, or one in the dynamic-people overlay, whose `memberships` is empty)
 * signs in as the real adapter reads such an account (../real/auth.ts): the role `none`, in no org (''), which the
 * ability layer refuses as an org id, so they have no org-scoped ability (safeinsights/sssb#332).
 */
function toUser(person: SeedPerson, activeOrgSlug: string): AuthUser {
    const override = readOverrides()[person.id] ?? {}
    const membership = resolveMembership(person, activeOrgSlug)
    const role: Role = membership?.role ?? 'none'
    return {
        id: person.id,
        name: override.name ?? person.name,
        email: person.email,
        emailVerified: seededEmailVerified(person),
        role,
        locale: override.locale ?? person.locale,
        // Ambient site: a person's tenant is fixed, never the active org's business.
        tenantSlug: person.tenantSlug,
        orgSlug: membership?.orgSlug ?? '',
        restricted: isRestricted(person.restricted, role),
    }
}

/**
 * Whether the seed makes the person's address verified: left out, it is; otherwise only `true` is, so a seed written in
 * JS that holds `null` or `'false'` is unverified, as Clerk's adapter reads an unknown value.
 */
function seededEmailVerified(person: SeedPerson): boolean {
    return person.emailVerified === undefined ? true : person.emailVerified === true
}

/** The orgs a person belongs to, each with its per-org role — drives the OrgSwitcher. */
function orgsForPerson(person: SeedPerson): OrgRef[] {
    return person.memberships.flatMap((m) => {
        const org = findOrg(m.orgSlug)
        return org ? [{ slug: org.slug, name: org.name, role: m.role }] : []
    })
}

async function readSession(): Promise<{ person: SeedPerson; orgSlug: string } | null> {
    const jar = await cookies()
    const token = jar.get(COOKIE_NAME)?.value
    if (!token) return null
    try {
        const { payload } = await jwtVerify(token, secret(), { issuer: ISSUER })
        const person = findPerson(payload.sub)
        if (!person) return null
        const claimed = typeof payload['org'] === 'string' ? payload['org'] : undefined
        // A stale/foreign org claim must not stick — fall back to the first membership.
        const orgSlug = resolveMembership(person, claimed ?? '')?.orgSlug ?? ''
        return { person, orgSlug }
    } catch {
        return null
    }
}

async function writeSession(personId: string, orgSlug: string): Promise<void> {
    const token = await new SignJWT({ org: orgSlug })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(personId)
        .setIssuer(ISSUER)
        .setIssuedAt()
        .setExpirationTime('7d')
        .sign(secret())
    const jar = await cookies()
    jar.set(COOKIE_NAME, token, { httpOnly: true, sameSite: 'lax', path: '/' })
}

/**
 * Simulated-mode-only surface used by /api/auth/dev-signin AND /api/simulator/viewpoint (NOT part of
 * AuthPort). Restores the person's remembered active org (Simulator continuity) when it's still
 * one they belong to, else falls back to their first membership; also sets the viewpoint cookie so
 * the Simulator panel's "whose world am I looking at" follows this sign-in. (Cross-tenant hopping
 * is picking a person whose home tenant differs — the person IS the site you're inhabiting.)
 */
export async function devSignIn(personId: string): Promise<void> {
    const person = findPerson(personId)
    if (!person) throw new ForbiddenError(`unknown person: ${personId}`)
    const remembered = readSimulatorState().people[`person:${personId}`]?.activeOrgSlug
    const orgSlug = resolveMembership(person, remembered ?? '')?.orgSlug ?? ''
    await writeSession(person.id, orgSlug)
    await writeViewpointCookie(`person:${personId}`)
}

/**
 * Simulated-mode-only surface used by /api/auth/accept-invite (NOT part of AuthPort — same doc-comment
 * convention as devSignIn). The real analog is Clerk's client-side ticket-strategy sign-up
 * (packages/kit/src/adapters/real/accept-invite-form.tsx), which isn't expressible as a server port method:
 * there's no session yet to call it against. Turns a pending invite into a full person, appends
 * it to the people.json overlay, removes the invite, signs the new person in, and points the
 * Simulator viewpoint cookie at them so the panel follows the switch.
 */
export async function acceptInvite(
    inviteId: string,
    profile: { name: string; locale?: string },
): Promise<{ id: string; tenantSlug: string }> {
    const invite = findInvite(inviteId)
    if (!invite) throw new ForbiddenError(`unknown invite: ${inviteId}`)
    if (typeof profile.name !== 'string') throw new ForbiddenError('invalid name')
    const name = profile.name.trim()
    if (!name) throw new ForbiddenError('name is required')
    // The same bound updateProfile keeps, so a person cannot get a name at sign-up that they could not set later.
    if (!isProfileName(name)) throw new ForbiddenError('invalid name')

    const person: SeedPerson = {
        id: `person-invited-${inviteId.slice(0, 8)}`,
        name,
        email: invite.email,
        // The new person starts life in the language they accepted the invite in.
        locale: LOCALES.includes(profile.locale as Locale) ? (profile.locale as Locale) : 'en',
        // Ambient site is the tenant that owns the org they were invited into.
        tenantSlug: findOrg(invite.orgSlug)?.tenantSlug ?? '',
        memberships: [{ orgSlug: invite.orgSlug, role: invite.role }],
        restricted: invite.role === 'restricted',
    }
    await writeJsonAtomic(peopleFile(), [...listDynamicPeople(), person])
    await writeJsonAtomic(
        invitesFile(),
        readInvites().filter((i) => i.id !== inviteId),
    )
    await writeSession(person.id, invite.orgSlug)
    await writeViewpointCookie(`person:${person.id}`)
    return { id: person.id, tenantSlug: person.tenantSlug }
}

export const fakeAuth: AuthPort = {
    async getCurrentUser(): Promise<AuthUser | null> {
        const session = await readSession()
        return session ? toUser(session.person, session.orgSlug) : null
    },

    async requireUser(): Promise<AuthUser> {
        const user = await this.getCurrentUser()
        if (!user) throw new AuthRequiredError()
        return user
    },

    async requireRole(...roles: Role[]): Promise<AuthUser> {
        const user = await this.requireUser()
        if (!roles.includes(user.role)) throw new ForbiddenError(`requires one of: ${roles.join(', ')}`)
        return user
    },

    signInPath(returnTo?: string): string {
        return returnTo ? `/signin?returnTo=${encodeURIComponent(returnTo)}` : '/signin'
    },

    async signOut(): Promise<void> {
        const jar = await cookies()
        jar.delete(COOKIE_NAME)
    },

    async updateProfile(update: ProfileUpdate): Promise<AuthUser> {
        const session = await readSession()
        if (!session) throw new AuthRequiredError()
        // Refused as the real adapter refuses (./../real/auth.ts), before anything is stored: a name that is not a
        // non-blank string of at most 256 characters, a locale this app does not ship. Only the two known fields are
        // stored, so a body with anything else in it cannot reach every page that renders this person.
        if (update.name !== undefined && !isProfileName(update.name)) throw new ForbiddenError('invalid name')
        if (update.locale !== undefined && !LOCALES.includes(update.locale)) throw new ForbiddenError('unknown locale')
        const overrides = readOverrides()
        overrides[session.person.id] = {
            ...overrides[session.person.id],
            ...(update.name === undefined ? {} : { name: update.name }),
            ...(update.locale === undefined ? {} : { locale: update.locale }),
        }
        await writeJsonAtomic(overridesFile(), overrides)
        return toUser(session.person, session.orgSlug)
    },

    async listMembers(orgSlug: string): Promise<Membership[]> {
        const members: Membership[] = listAllPeople()
            .filter((p) => p.memberships.some((m) => m.orgSlug === orgSlug))
            .map((p) => {
                const user = toUser(p, orgSlug)
                return { id: p.id, name: user.name, email: p.email, role: user.role, status: 'active' as const }
            })
        const invited: Membership[] = readInvites()
            .filter((i) => i.orgSlug === orgSlug)
            .map((i) => ({ id: i.id, name: null, email: i.email, role: i.role, status: 'invited' as const }))
        return [...members, ...invited]
    },

    async getMember(orgSlug: string, userId: string): Promise<MemberStanding | null> {
        // Read afresh from the world on every call (seed + accepted invites): nothing is cached, so a
        // person who leaves the org is a non-member on the very next call.
        const person = findPerson(userId)
        const membership = person?.memberships.find((m) => m.orgSlug === orgSlug)
        if (!person || !membership) return null
        return {
            role: membership.role,
            restricted: isRestricted(person.restricted, membership.role),
            name: readOverrides()[person.id]?.name ?? person.name,
            email: person.email,
            emailVerified: seededEmailVerified(person),
        }
    },

    async createInvite(invite: InviteInput): Promise<CreatedInvite> {
        if (!isRole(invite.role)) throw new ForbiddenError('unknown role')
        const stored: StoredInvite = {
            id: crypto.randomUUID(),
            email: invite.email,
            role: invite.role,
            orgSlug: invite.orgSlug,
            invitedAt: new Date().toISOString(),
        }
        await writeJsonAtomic(invitesFile(), [...readInvites(), stored])
        // The accept page finds the invitation by its id (`findInvite`).
        const acceptUrl = new URL(invite.acceptPageUrl)
        acceptUrl.searchParams.set('invite', stored.id)
        return {
            id: stored.id,
            name: null,
            email: stored.email,
            role: stored.role,
            status: 'invited',
            acceptUrl: acceptUrl.toString(),
        }
    },

    async listMyOrgs(): Promise<OrgRef[]> {
        const session = await readSession()
        if (!session) return []
        return orgsForPerson(session.person)
    },

    async setActiveOrg(orgSlug: string): Promise<void> {
        const session = await readSession()
        if (!session) throw new AuthRequiredError()
        if (!session.person.memberships.some((m) => m.orgSlug === orgSlug)) {
            throw new ForbiddenError(`no membership in org: ${orgSlug}`)
        }
        await writeSession(session.person.id, orgSlug)
        updatePersonState(`person:${session.person.id}`, { activeOrgSlug: orgSlug })
    },

    findAccount: (tenantSlug, lookup) => fakeAccountMethods().findAccount(tenantSlug, lookup),
    revokeInvites: (email, orgSlugs) => fakeAccountMethods().revokeInvites(email, orgSlugs),
    removeFromOrgs: (tenantSlug, userId, orgSlugs) => fakeAccountMethods().removeFromOrgs(tenantSlug, userId, orgSlugs),
    memberOrgs: (tenantSlug, userId, orgSlugs) => fakeAccountMethods().memberOrgs(tenantSlug, userId, orgSlugs),
    deleteAccount: (tenantSlug, userId, orgSlugs) => fakeAccountMethods().deleteAccount(tenantSlug, userId, orgSlugs),
}

/**
 * The simulated world's accounts as a personal-data request reaches them (../configured-auth.ts `accountMethods`, which
 * confines each call to its tenant): a deleted seed person is tombstoned in the erasure overlay, a dynamic one is
 * removed from `people.json` too, and an org an erasure removes a kept person from is recorded there.
 */
const fakeAccounts: ProviderAccounts = {
    async byId(userId) {
        const person = findPerson(userId)
        return person ? accountRecord(person) : null
    },
    async byEmail(email) {
        return listAllPeople()
            .filter((person) => person.email.toLowerCase() === email)
            .map(accountRecord)
    },
    async revokeInvites(email, orgSlugs) {
        const all = readInvites()
        const kept = all.filter(
            (invite) => !(orgSlugs.includes(invite.orgSlug) && invite.email.toLowerCase() === email),
        )
        // Read and written with no await between: the erasure's run revokes a few addresses at once, and two calls
        // interleaved on the one file would each write back the invitation the other revoked.
        if (kept.length !== all.length) writeJsonAtomicSync(invitesFile(), kept)
        return all.length - kept.length
    },
    async removeFromOrgs(userId, orgSlugs) {
        const person = findPerson(userId)
        if (!person) return 0
        const leaving = person.memberships.map((m) => m.orgSlug).filter((slug) => orgSlugs.includes(slug))
        if (leaving.length === 0) return 0
        const overlay = readErasure()
        overlay.leftOrgs[userId] = [...new Set([...(overlay.leftOrgs[userId] ?? []), ...leaving])]
        await writeJsonAtomic(erasureFile(), overlay)
        return leaving.length
    },
    async orgsOf(userId) {
        return findPerson(userId)?.memberships.map((m) => m.orgSlug) ?? []
    },
    async clearAppData(userId, orgSlugs) {
        // What SSSB writes to a Clerk account for this app is the remembered active org; the simulated world keeps
        // it in the Simulator's state.
        forgetActiveOrg(`person:${userId}`, orgSlugs)
    },
    async deleteAccount(userId) {
        if (!findPerson(userId)) return 'absent'
        const overlay = readErasure()
        overlay.deleted = [...new Set([...overlay.deleted, userId])]
        delete overlay.leftOrgs[userId]
        await writeJsonAtomic(erasureFile(), overlay)
        const dynamic = listDynamicPeople()
        if (dynamic.some((person) => person.id === userId)) {
            await writeJsonAtomic(
                peopleFile(),
                dynamic.filter((person) => person.id !== userId),
            )
        }
        const overrides = readOverrides()
        if (overrides[userId]) {
            delete overrides[userId]
            await writeJsonAtomic(overridesFile(), overrides)
        }
        forgetPerson(`person:${userId}`)
        return 'deleted'
    },
}

function accountRecord(person: SeedPerson): ProviderAccountRecord {
    return {
        id: person.id,
        name: readOverrides()[person.id]?.name ?? person.name,
        // Verified addresses only, as Clerk's adapter keeps them (../real/auth.ts `accountRecord`): a person the seed
        // marks unverified is found by id, never by an address nobody proved, and carries none into a request.
        emails: seededEmailVerified(person) ? [person.email] : [],
        // An empty claim is no claim, as Clerk's adapter reads it.
        tenantClaim: person.tenantSlug || undefined,
    }
}

/** The personal-data methods, as the environment's auth settings confine them (read per call, as the settings are). */
const fakeAccountMethods = () => accountMethods(fakeAccounts, authSettings())

/**
 * The simulated world's people as the auth settings see them (../configured-auth.ts): who is signed in and whether an
 * account exists, with no org or role in it. A person's seeded tenant is their tenant claim, so a world run in single
 * tenancy must seed its people in the configured tenant, as a deployment's accounts must not claim another.
 */
export const fakeIdentitySource: ProviderIdentitySource = {
    accounts: fakeAccounts,
    async current() {
        const session = await readSession()
        if (!session) return null
        const user = toUser(session.person, session.orgSlug)
        return {
            id: user.id,
            name: user.name,
            email: user.email,
            emailVerified: user.emailVerified,
            locale: user.locale,
            // An empty claim is no claim, as Clerk's adapter reads it.
            tenantClaim: session.person.tenantSlug || undefined,
        }
    },
    async account(userId) {
        const person = findPerson(userId)
        if (!person) return null
        const name = readOverrides()[person.id]?.name ?? person.name
        return {
            tenantClaim: person.tenantSlug || undefined,
            name,
            email: person.email,
            emailVerified: seededEmailVerified(person),
        }
    },
}

/** A display name the auth port accepts: a string with something in it, at most 256 characters (SSSB's limit). */
function isProfileName(name: unknown): name is string {
    return typeof name === 'string' && name.trim() !== '' && name.length <= 256
}
