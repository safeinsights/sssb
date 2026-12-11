import { expect } from 'vitest'
import { type AuditHookRow, type AuditSubjectRef, auditRowExtra } from '../core/audit-list'
import type { AuthPort, AuthUser } from '../ports/auth'
import type { DbPort } from '../ports/db'
import {
    type AuditDetailResolver,
    type AuditDetailResolvers,
    type AuditHookContext,
    type AuditSubjectSearch,
    auditHookContext,
} from '../server-lib/audit-list'

/** Rows naming some subjects, and those subjects. */
interface SeededSubjects {
    rows: readonly AuditHookRow[]
    subjects: readonly AuditSubjectRef[]
}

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
     * Seeds subjects in the app's own tables, and returns rows naming them, and search terms.
     *
     * - `foreign`: subjects the reader must never see through the list, one in another team of the reader's tenant,
     *   and one the reader's rules refuse them (a restricted record) if the app has such; with rows naming them, as the
     *   reader's trail might (a two-sided row naming another team's record).
     * - `own`: subjects of the reader's own team that the reader may see, with rows naming them: the control, which
     *   proves the hooks were really asked and that a term really matches.
     * - `terms`: words that both an own subject's text and a foreign subject's text hold.
     *
     * Every hook in `details` needs at least one row of its verb on each side.
     */
    seed: (context: AuditHookContext) => Promise<{
        foreign: SeededSubjects
        own: SeededSubjects
        terms: readonly string[]
    }>
}

/**
 * Proves an app's audit-list hooks keep to the reader (safeinsights/sssb#473). Each detail hook is run on a batch mixing
 * the reader's own rows and rows naming subjects the reader may not see, on the foreign rows alone and on the own rows
 * alone, as a page may hand them: it must give a line or a link for an own row, the same whatever else is in the batch,
 * and nothing for a foreign one. The subject search must find an own subject and no foreign one for every term. Both
 * are run once more for the same reader with a `can` that admits nothing, where neither may answer. A hook reads the app's own tables in the reader's tenant, so only the hook can keep to
 * the reader's team and to what the reader may open, through `context.scope.orgId` and `context.can`; this is the test
 * that it does. Call it from the app's tests with the hooks its route uses.
 *
 * It fails when handed nothing to prove (no detail hook and no subject search), and on a `details` entry that is not a
 * function. What it cannot check is the seed: that a foreign subject really exists, in another team of the tenant. A
 * seed whose foreign rows name records that do not exist passes every foreign assertion without proving any scoping;
 * only the pass with a `can` that admits nothing holds whatever the seed says. Seed real records.
 */
export async function expectAuditHooksScoped(options: AuditHooksScopedOptions): Promise<void> {
    // Every own key, as `loadAuditPage` finds a verb's hook (`Object.hasOwn`), enumerable or not. An entry left
    // undefined is no hook; anything else that is not a function is a mistake, which the list would skip unproven.
    const details: Readonly<Record<string, unknown>> = options.details ?? {}
    const entries = Object.getOwnPropertyNames(details)
        .map((verb): [string, unknown] => [verb, details[verb]])
        .filter(([, resolver]) => resolver !== undefined)
    for (const [verb, resolver] of entries)
        expect(typeof resolver, `details["${verb}"] is not a function: its hook is unproven`).toBe('function')
    const hooks = entries.filter((entry): entry is [string, AuditDetailResolver] => typeof entry[1] === 'function')
    expect(
        hooks.length > 0 || options.subjectSearch !== undefined,
        'expectAuditHooksScoped was handed no detail hook and no subject search: it proves nothing',
    ).toBe(true)
    const context = await auditHookContext(options.deps, options.reader)
    const { foreign, own, terms } = await options.seed(context)
    const foreignRows = new Set(foreign.rows.map((row) => row.id))
    // The same reader, who may read nothing: a hook that keeps to the team by its own org filter alone, never asking
    // `can`, answers here, and fails.
    const blind: AuditHookContext = { ...context, can: () => false }
    const extras = (answers: ReadonlyMap<string, unknown>, rows: readonly AuditHookRow[]) =>
        rows.map((row) => auditRowExtra(answers.get(row.id)))

    for (const [verb, resolver] of hooks) {
        const theirs = foreign.rows.filter((row) => row.action === verb)
        const ours = own.rows.filter((row) => row.action === verb)
        expect(theirs.length, `seed gave no foreign row of ${verb}: its hook is unproven`).toBeGreaterThan(0)
        expect(ours.length, `seed gave no own row of ${verb}: its hook is unproven`).toBeGreaterThan(0)
        // As a page may hand them: mixed, the own rows first; the foreign rows alone; the own rows alone.
        const mixed = await resolver([...ours, ...theirs], context)
        const alone = await resolver(theirs, context)
        for (const answers of [mixed, alone])
            for (const row of theirs)
                expect(
                    auditRowExtra(answers.get(row.id)),
                    `the ${verb} hook gave a detail or a link for ${row.subjectType} ${row.subjectId ?? ''}, which the reader may not see`,
                ).toEqual({})
        expect(
            ours.some((row) => !foreignRows.has(row.id) && Object.keys(auditRowExtra(mixed.get(row.id))).length > 0),
            `the ${verb} hook gave nothing for the reader's own rows: the proof proved nothing`,
        ).toBe(true)
        // An own row's answer is its own, whatever else is in the batch: never another row's subject.
        expect(
            extras(await resolver(ours, context), ours),
            `the ${verb} hook answered the reader's own rows differently beside the foreign ones`,
        ).toEqual(extras(mixed, ours))
        expect(
            extras(await resolver(ours, blind), ours).filter((extra) => Object.keys(extra).length > 0),
            `the ${verb} hook answered for a reader who may read nothing: it does not ask context.can`,
        ).toEqual([])
    }

    if (options.subjectSearch) {
        expect(terms.length, 'seed gave no search term: the subject search is unproven').toBeGreaterThan(0)
        expect(foreign.subjects.length, 'seed gave no foreign subject: the subject search is unproven').toBeGreaterThan(
            0,
        )
        expect(own.subjects.length, 'seed gave no own subject: the subject search is unproven').toBeGreaterThan(0)
        const key = (subject: AuditSubjectRef) => `${subject.type}\u0000${subject.id}`
        const theirs = new Set(foreign.subjects.map(key))
        const ours = new Set(own.subjects.map(key))
        for (const term of terms) {
            const found = await options.subjectSearch(term, context)
            expect(
                found.filter((subject) => theirs.has(key(subject))),
                `the subject search found, for "${term}", a subject the reader may not see`,
            ).toEqual([])
            expect(
                found.some((subject) => ours.has(key(subject))),
                `the subject search found none of the reader's own subjects for "${term}": the term proves nothing`,
            ).toBe(true)
            expect(
                await options.subjectSearch(term, blind),
                `the subject search found, for "${term}", subjects for a reader who may read nothing: it does not ask context.can`,
            ).toEqual([])
        }
    }
}
