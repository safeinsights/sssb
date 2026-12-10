import { expect } from 'vitest'
import { type AuditHookRow, type AuditSubjectRef, auditRowExtra } from '../core/audit-list'
import type { AuthPort, AuthUser } from '../ports/auth'
import type { DbPort } from '../ports/db'
import {
    type AuditDetailResolvers,
    type AuditHookContext,
    type AuditSubjectSearch,
    auditHookContext,
} from '../server-lib/audit-list'

/** What an app's test hands {@link expectAuditHooksScoped}. */
export interface AuditHooksScopedOptions {
    deps: { db: DbPort; auth: Pick<AuthPort, 'listMembers'> }
    /** A reader the list admits (an admin of their team), whose context the hooks are run in. */
    reader: AuthUser
    /** The app's detail hooks, as its audit route passes them to `loadAuditPage`. */
    details?: AuditDetailResolvers<string>
    /** The app's subject search, as its audit route passes it. */
    subjectSearch?: AuditSubjectSearch
    /**
     * Seeds, in the app's own tables, subjects the reader must never see through the list: one in another team of the
     * reader's tenant, and one the reader's own rules refuse them (a restricted record), if the app has such. Returns
     * rows naming them (as the reader's trail might: a two-sided row naming another team's record, a row naming a
     * record the reader may not open), each with a verb the hooks handle, and search terms that the subjects' own text
     * holds.
     */
    seedForeign: (context: AuditHookContext) => Promise<{
        rows: readonly AuditHookRow[]
        subjects: readonly AuditSubjectRef[]
        terms: readonly string[]
    }>
}

/**
 * Proves an app's audit-list hooks keep to the reader (safeinsights/sssb#473): run over rows naming subjects the reader
 * may not see, no detail hook gives a line or a link for one, and the subject search never finds one. A hook reads the
 * app's own tables in the reader's tenant, so only the hook can keep to the reader's team and to what the reader may
 * open, through `context.scope.orgId` and `context.can`; this is the test that it does. Call it from the app's tests
 * with the hooks its route uses.
 */
export async function expectAuditHooksScoped(options: AuditHooksScopedOptions): Promise<void> {
    const context = await auditHookContext(options.deps, options.reader)
    const seeded = await options.seedForeign(context)
    let exercised = 0

    const byVerb = new Map<string, AuditHookRow[]>()
    for (const row of seeded.rows) byVerb.set(row.action, [...(byVerb.get(row.action) ?? []), row])
    for (const [verb, rows] of byVerb) {
        const resolver = options.details?.[verb]
        if (typeof resolver !== 'function') continue
        exercised += 1
        const answers = await resolver(rows, context)
        for (const row of rows)
            expect(
                auditRowExtra(answers.get(row.id)),
                `the ${verb} hook gave a detail or a link for ${row.subjectType} ${row.subjectId ?? ''}, which the reader may not see`,
            ).toEqual({})
    }

    if (options.subjectSearch) {
        const foreign = new Set(seeded.subjects.map((subject) => `${subject.type}\u0000${subject.id}`))
        for (const term of seeded.terms) {
            exercised += 1
            const found = await options.subjectSearch(term, context)
            expect(
                found.filter((subject) => foreign.has(`${subject.type}\u0000${subject.id}`)),
                `the subject search found, for "${term}", a subject the reader may not see`,
            ).toEqual([])
        }
    }

    expect(
        exercised,
        'seedForeign gave no row a hook handles, and no search term: the proof proved nothing',
    ).toBeGreaterThan(0)
}
