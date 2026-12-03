import { isRestricted } from '../core/roles'
import type { Locale } from '../core/locale'
import type { SecondFactorState } from '../core/second-factor'
import type {
    Account,
    AccountDeletion,
    AccountLookup,
    AuthPort,
    AuthRefusal,
    AuthUser,
    CreatedInvite,
    MemberStanding,
    Membership,
    OrgRef,
} from '../ports/auth'
import { AmbiguousAccountError, AuthRequiredError, ForbiddenError } from '../ports/errors'
import { type AuthSettings, fixedOrgProblem } from './auth-tenancy'

/** A signed-in person as the identity provider knows them: who they are, and any tenant they claim. */
export interface ProviderIdentity {
    id: string
    name: string
    email: string
    /** `AuthUser.emailVerified`: the primary address is verified by the provider, `false` when unknown. */
    emailVerified: boolean
    /** `AuthUser.secondFactor`: left out when the provider does not say, which reads as no factor. */
    secondFactor?: SecondFactorState
    locale: Locale
    /**
     * The account's tenant claim under the metadata key: the slug it names, `undefined` when it names none (the key is
     * absent, null or empty), or `null` when it holds something that is not a slug at all, which single tenancy
     * refuses.
     */
    tenantClaim: string | null | undefined
}

/** Another account, as `getMember` needs it: its tenant claim, and how to reach it. */
export type ProviderAccount = Pick<ProviderIdentity, 'tenantClaim' | 'email' | 'emailVerified'> & {
    name: string | null
}

/** An account as the provider holds it, for a personal-data request: its addresses, and the tenant it claims. */
export interface ProviderAccountRecord {
    id: string
    name: string | null
    /**
     * Every VERIFIED address on the account; `accountMethods` lower-cases them. An address a person added without
     * proving it is left out: counted, it would let them pull another person's invitations or inbound mail into their
     * own erasure or export.
     */
    emails: string[]
    /** As `ProviderIdentity.tenantClaim`. */
    tenantClaim: string | null | undefined
}

/**
 * The provider's raw operations behind a personal-data request, with no tenant in them: `accountMethods` below
 * confines each to the tenant it is given, once, for both adapters and every auth setting. A banned account is found
 * (it still has data); `byId` and `deleteAccount` answer an unknown id as absent rather than throwing.
 */
export interface ProviderAccounts {
    byId(userId: string): Promise<ProviderAccountRecord | null>
    /** Every account holding `email` (already lower-cased), case-insensitively. */
    byEmail(email: string): Promise<ProviderAccountRecord[]>
    /** Revoke every pending invitation to `email` (lower-cased) in each org, reading every page; returns the count. */
    revokeInvites(email: string, orgSlugs: readonly string[]): Promise<number>
    /** Remove the account from each org it belongs to; returns the count. */
    removeFromOrgs(userId: string, orgSlugs: readonly string[]): Promise<number>
    /**
     * Every org the account belongs to, wherever it is (not only this tenant's), by slug; Clerk's adapter gives an org
     * without a slug by its id, which matches no slug, so `deleteAccount` counts it as elsewhere.
     */
    orgsOf(userId: string): Promise<string[]>
    /**
     * Remove what SSSB wrote to the account for this app, leaving the account (the `keep` erasure): the remembered team,
     * only when it names one of `orgSlugs`, since another SSSB app on the instance writes the same key.
     */
    clearAppData(userId: string, orgSlugs: readonly string[]): Promise<void>
    deleteAccount(userId: string): Promise<'deleted' | 'absent'>
}

type AccountMethods = Pick<
    AuthPort,
    'findAccount' | 'revokeInvites' | 'removeFromOrgs' | 'memberOrgs' | 'deleteAccount'
>

/** The address a lookup or a revocation names, as the provider matches it: trimmed and lower-cased. */
function normalEmail(email: string): string {
    if (typeof email !== 'string' || email.trim() === '') throw new Error('an address is required')
    return email.trim().toLowerCase()
}

/**
 * The auth port's personal-data methods (ADR-0016) over a provider's raw operations, as the settings place people:
 * the one place where each is confined to its tenant, so the fake, Clerk and every pairing of settings agree.
 *
 * **The tenant.** In a multi tenancy an account belongs to the tenant its claim names, and to no tenant when it names
 * none; in a single tenancy, to the configured tenant when it names that one or none (the guard sessions get). Any
 * other account does not exist for the call: `findAccount` answers null, `removeFromOrgs` 0, `memberOrgs` none,
 * `deleteAccount` `absent`. Without this, an operator of one tenant on a shared multi-tenant instance could erase
 * another tenant's person.
 *
 * **A fixed org source** has no provider orgs or invitations: `revokeInvites` and `removeFromOrgs` answer 0, and
 * `memberOrgs` none.
 *
 * **`removeFromOrgs` and `memberOrgs` are confined by the orgs they are given**, the tenant's own, so they also reach
 * an account that claims no tenant (an invitee whose claim was never written), never one that claims another.
 *
 * **`accountErasure`.** `delete` deletes the account, unless it belongs to an org outside the tenant's, which deleting it
 * would take from that org too, or (a fixed org source) its claim does not name the tenant, which on a shared instance
 * may be another product's user; `keep` (the default), and those cases, leave it and clear what SSSB wrote to it.
 */
export function accountMethods(accounts: ProviderAccounts, settings: AuthSettings): AccountMethods {
    const fixed = settings.orgSource.kind === 'fixed'
    const inTenant = (tenantSlug: string, claim: string | null | undefined): boolean => {
        if (typeof tenantSlug !== 'string' || tenantSlug === '') return false
        if (settings.tenancy.kind === 'single') {
            return tenantSlug === settings.tenancy.tenantSlug && (claim === undefined || claim === tenantSlug)
        }
        return claim === tenantSlug
    }
    // An unclaimed account is admitted only for a tenant this deployment serves: any tenant in a multi tenancy (the orgs
    // passed are that tenant's), the configured one in a single tenancy.
    const unclaimedOrOurs =
        (tenantSlug: string) =>
        (claim: string | null | undefined): boolean =>
            claim === undefined
                ? settings.tenancy.kind === 'multi' || tenantSlug === settings.tenancy.tenantSlug
                : inTenant(tenantSlug, claim)
    const toAccount = (record: ProviderAccountRecord): Account => ({
        id: record.id,
        name: record.name,
        emails: [...new Set(record.emails.map((email) => email.toLowerCase()))],
    })
    const accountIn = async (
        tenantSlug: string,
        userId: string,
        admit: (claim: string | null | undefined) => boolean = (claim) => inTenant(tenantSlug, claim),
    ): Promise<ProviderAccountRecord | null> => {
        if (typeof userId !== 'string' || userId === '' || typeof tenantSlug !== 'string' || tenantSlug === '') {
            return null
        }
        const record = await accounts.byId(userId)
        return record && record.id === userId && admit(record.tenantClaim) ? record : null
    }

    return {
        async findAccount(tenantSlug: string, lookup: AccountLookup): Promise<Account | null> {
            if ('id' in lookup) {
                const record = await accountIn(tenantSlug, lookup.id)
                return record ? toAccount(record) : null
            }
            const email = normalEmail(lookup.email)
            // Matched again here, never trusted from the provider's filter: a filter that were ever ignored would hand
            // back somebody else.
            const found = (await accounts.byEmail(email)).filter(
                (record) =>
                    record.emails.some((held) => held.toLowerCase() === email) &&
                    inTenant(tenantSlug, record.tenantClaim),
            )
            if (found.length > 1) throw new AmbiguousAccountError()
            return found[0] ? toAccount(found[0]) : null
        },

        async revokeInvites(email: string, orgSlugs: readonly string[]): Promise<number> {
            if (fixed || orgSlugs.length === 0) return 0
            return accounts.revokeInvites(normalEmail(email), orgSlugs)
        },

        async removeFromOrgs(tenantSlug: string, userId: string, orgSlugs: readonly string[]): Promise<number> {
            if (fixed || orgSlugs.length === 0) return 0
            if (!(await accountIn(tenantSlug, userId, unclaimedOrOurs(tenantSlug)))) return 0
            return accounts.removeFromOrgs(userId, orgSlugs)
        },

        async memberOrgs(tenantSlug: string, userId: string, orgSlugs: readonly string[]): Promise<string[]> {
            if (fixed || orgSlugs.length === 0) return []
            if (!(await accountIn(tenantSlug, userId, unclaimedOrOurs(tenantSlug)))) return []
            const theirs = new Set(await accounts.orgsOf(userId))
            return [...new Set(orgSlugs)].filter((slug) => theirs.has(slug))
        },

        async deleteAccount(tenantSlug: string, userId: string, orgSlugs: readonly string[]): Promise<AccountDeletion> {
            const record = await accountIn(tenantSlug, userId)
            if (!record) return 'absent'
            // Under a fixed org source the tenant's orgs are not the provider's, so none of the account's provider orgs
            // is ours: any membership there is another product's, and nothing SSSB wrote names one.
            const ours = fixed ? [] : orgSlugs
            // Under a fixed org source, deleted only when its claim names the tenant: with no provider org of the
            // tenant's to place it by, an account a single tenancy admits for claiming none may be another product's
            // user on a shared instance. Under the provider's org source, its orgs place it: deleted unless one is
            // outside the tenant's, claimed or not (safeinsights/sssb#101, A-4, as ruled on 2026-12-01).
            if (settings.accountErasure === 'delete' && (!fixed || record.tenantClaim === tenantSlug)) {
                const elsewhere = (await accounts.orgsOf(userId)).some((slug) => !ours.includes(slug))
                if (!elsewhere) return accounts.deleteAccount(userId)
            }
            await accounts.clearAppData(userId, ours)
            return 'kept'
        },
    }
}

/** What the auth settings need from an adapter beyond its port: the provider's facts, with no org or role in them. */
export interface ProviderIdentitySource {
    /** The person signed in on this request, or null. */
    current(): Promise<ProviderIdentity | null>
    /**
     * Another account by id: null when the provider has none, or would not let it act (a banned account). For a
     * person who arrived without a session (an API token, an inbound email), so they are judged as now.
     */
    account(userId: string): Promise<ProviderAccount | null>
    /** The provider's raw operations for a personal-data request (`accountMethods`). */
    accounts: ProviderAccounts
}

/**
 * The auth port as the deployment's settings place people (./auth-tenancy.ts), over either adapter, the fake or Clerk,
 * so the settings mean the same in a simulated world as in a deployment. On the defaults (multi tenancy, the provider's
 * organizations) it is the adapter itself, untouched.
 *
 * **Single tenancy changes where the tenant comes from, and nothing else.** The person's tenant is the configured one,
 * and a person whose account names a different tenant under the metadata key, or holds there something that is not a
 * slug, is no user at all, and has no standing anywhere as a credential (`getMember`): that is a multi-tenant instance
 * switched to this mode by mistake, and admitting them would put another tenant's people in this one. Refused without
 * signing out: this runs while server components render, where a session cookie cannot be changed, and on a shared
 * instance it would end their session in the other product. `refusal` says why to the sign-in page, which offers the
 * person an explicit sign-out (`@sssb/kit/components/auth/account-refused`). Over the provider's organizations, every method is
 * otherwise the adapter's, with its organizations, roles, members and invitations; the ones that act for the signed-in
 * person (`updateProfile`, `createInvite`, `listMyOrgs`, `setActiveOrg`) run the tenant guard first, and `getMember`
 * runs it after the provider's membership.
 *
 * **A fixed org source places everyone in one org with one role**, and what each method means follows from it:
 * - `getCurrentUser`: the home org and the configured role, whatever the provider's metadata says. No role is read from
 *   the provider: on an instance shared with another product, that product may write the same metadata for its own
 *   reasons.
 * - `getMember`: the same standing, with the account's name and email, for an account the provider still has, in the
 *   home org; null for any other org, and for an unknown or banned account.
 * - `listMembers`: empty. Membership is implicit, and listing the provider's users would enumerate everyone on the
 *   instance, another product's users included, and mail them. So no one is an org admin: the end of a job submitted
 *   with a requester goes to that person instead (../server-lib/notify.ts `notifyJobTerminal`), and an app addresses
 *   its own notifications to the people it knows. SSSB's own rules let neither offered role submit a `Job` (create
 *   needs a non-restricted member), so such a job is one the app's own rules let the person start.
 * - `createInvite`: refused. Anyone the provider signs in is already placed in the home org; an app adds people through
 *   its provider's own sign-up.
 * - `listMyOrgs`: the home org alone, named by its org row's name, which the caller supplies a lookup for (`orgName`;
 *   the slug when the row is missing). `setActiveOrg`: the home org
 *   is accepted and changes nothing; any other is refused.
 *
 * `signInPath` and `signOut` are always the adapter's, and `updateProfile` writes through it after the guard. The
 * personal-data methods are `accountMethods` over the source's `accounts`, as they are in each adapter itself.
 */
export function configuredAuth(
    base: AuthPort,
    settings: AuthSettings,
    source: ProviderIdentitySource,
    staffOrgSlug: string,
    /**
     * The display name of an org, by its tenant's slug and its own, or null when there is no such row: how a fixed org
     * source names its home org, since this module knows it only by slug. Left out (a test), the slug is the name.
     */
    orgName?: (tenantSlug: string, orgSlug: string) => Promise<string | null>,
): AuthPort {
    const { tenancy, orgSource } = settings
    if (tenancy.kind === 'multi' && orgSource.kind === 'provider') return base
    const problem = fixedOrgProblem(orgSource, staffOrgSlug)
    if (problem) throw new Error(problem)
    // authSettings refuses this pairing; refused again here, for a caller that builds the settings itself.
    if (orgSource.kind === 'fixed' && tenancy.kind !== 'single')
        throw new Error('a fixed org source needs a single tenancy')

    const admitted = (claim: string | null | undefined) =>
        tenancy.kind === 'multi' || claim === undefined || claim === tenancy.tenantSlug
    const fixed = orgSource.kind === 'fixed' ? orgSource : null
    const fixedRestricted = fixed ? isRestricted(undefined, fixed.role) : false

    const port: AuthPort = {
        async getCurrentUser(): Promise<AuthUser | null> {
            const identity = await source.current()
            if (!identity || !admitted(identity.tenantClaim)) return null
            if (fixed) {
                return {
                    id: identity.id,
                    name: identity.name,
                    email: identity.email,
                    emailVerified: identity.emailVerified,
                    ...(identity.secondFactor ? { secondFactor: identity.secondFactor } : {}),
                    locale: identity.locale,
                    role: fixed.role,
                    // A fixed org source needs a single tenancy (refused above otherwise).
                    tenantSlug: tenancy.kind === 'single' ? tenancy.tenantSlug : '',
                    orgSlug: fixed.homeOrgSlug,
                    restricted: fixedRestricted,
                }
            }
            // Single tenancy over the provider's organizations: the adapter's user, in the configured tenant. The
            // adapter reads the signed-in account again; within a server render Clerk's adapter shares that read with
            // the identity source's, so it costs no second call there (a route handler still makes both).
            const user = await base.getCurrentUser()
            if (!user || user.id !== identity.id) return null
            return tenancy.kind === 'single' ? { ...user, tenantSlug: tenancy.tenantSlug } : user
        },

        async requireUser(): Promise<AuthUser> {
            const user = await port.getCurrentUser()
            if (!user) throw new AuthRequiredError()
            return user
        },

        async requireRole(...roles): Promise<AuthUser> {
            const user = await port.requireUser()
            if (!roles.includes(user.role)) throw new ForbiddenError(`requires one of: ${roles.join(', ')}`)
            return user
        },

        signInPath(returnTo?: string): string {
            return base.signInPath(returnTo)
        },

        async signOut(): Promise<void> {
            await base.signOut()
        },

        async updateProfile(update): Promise<AuthUser> {
            await port.requireUser()
            await base.updateProfile(update)
            return port.requireUser()
        },

        async getMember(orgSlug: string, userId: string): Promise<MemberStanding | null> {
            if (!fixed) {
                // The provider's organizations: its own membership first, so a non-member costs what it always did,
                // then the tenant guard.
                const standing = await base.getMember(orgSlug, userId)
                if (!standing) return null
                const account = await source.account(userId)
                return account && admitted(account.tenantClaim) ? standing : null
            }
            if (orgSlug !== fixed.homeOrgSlug) return null
            const account = await source.account(userId)
            if (!account || !admitted(account.tenantClaim)) return null
            return {
                role: fixed.role,
                restricted: fixedRestricted,
                name: account.name,
                email: account.email,
                emailVerified: account.emailVerified,
            }
        },

        async listMembers(orgSlug: string): Promise<Membership[]> {
            return fixed ? [] : base.listMembers(orgSlug)
        },

        async createInvite(invite): Promise<CreatedInvite> {
            if (fixed) {
                throw new ForbiddenError(
                    'a fixed org source places everyone the identity provider signs in in the home org, so there is ' +
                        'no one to invite (AUTH_ORG_SOURCE=fixed)',
                )
            }
            // The adapter checks only that someone is signed in; the tenant guard is this port's.
            await port.requireUser()
            return base.createInvite(invite)
        },

        async listMyOrgs(): Promise<OrgRef[]> {
            const user = await port.getCurrentUser()
            if (!user) return []
            if (fixed) {
                // The org row's name, read per call (a rename shows at once); the slug when the row is missing,
                // which the cutover row `auth-tenancy` says to create.
                // A failed read falls back too: a display name never takes the page down.
                const name =
                    (await orgName?.(user.tenantSlug, fixed.homeOrgSlug).catch(() => null)) ?? fixed.homeOrgSlug
                return [{ slug: fixed.homeOrgSlug, name, role: fixed.role }]
            }
            return base.listMyOrgs()
        },

        async refusal(): Promise<AuthRefusal | null> {
            // The guard's own reason, from the same identity read. Its callers are the sign-in pages, not every request.
            const identity = await source.current()
            return identity && !admitted(identity.tenantClaim) ? { reason: 'other-tenant' } : null
        },

        async setActiveOrg(orgSlug: string): Promise<void> {
            await port.requireUser()
            if (!fixed) return base.setActiveOrg(orgSlug)
            if (orgSlug !== fixed.homeOrgSlug) throw new ForbiddenError(`no membership in org: ${orgSlug}`)
        },

        // Personal-data requests: the provider's operations, confined to the tenant as these settings place people.
        ...accountMethods(source.accounts, settings),
    }
    return port
}
