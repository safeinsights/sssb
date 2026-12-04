import { readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { expect } from 'vitest'
import { isDirectory, loadedSpecifiers, relativeTo, renderingFiles, resolverFor, wrappersOf } from './auth-provider'
import type { CheckImpl } from './types'

/**
 * `second-factor-page`: the app has a security page that a person whose session lacks a required second factor
 * (`params.auth.secondFactor`, safeinsights/sssb#421) can reach. To the rest of the app that person is nobody, so a page
 * under a layout that turns a signed-out visitor away is a loop: they are sent to sign in, which sends them back. It
 * holds whether or not the setting is on, since a deployment turns it on without a code change.
 *
 * How it reads the app: a page under `src/app` serves `/[locale]/security` once route groups `(name)` and slots `@name`
 * are dropped from its path; that file reads `pendingSecondFactor` off the `auth` it imports from
 * `@sssb/kit/adapters/index`, and neither `auth.requireUser` nor `auth.requireRole`; and no layout or template wrapping
 * it imports `redirect`, `permanentRedirect`, `unauthorized` or `forbidden` from `next/navigation`, or reads
 * `auth.requireUser` or `auth.requireRole`. For a wrapper below `[locale]` (a route group's), the app modules it imports
 * are read the same way, at any depth, so a guard component counts; the root and locale layouts wrap every page and
 * import much that has nothing to do with them, so only their own file is read. A `'use server'` module is not read:
 * its redirect answers an action, not the page.
 *
 * What it does not read: whether a redirect it finds would run for this person (a layout that redirects for another
 * reason fails too, and the app opts out by name), a redirect made any other way (a helper in a package, `notFound()`, a
 * client router, the proxy), what the page does with what it reads, or a path alias other than `@/` and
 * `@sssb/app-config/`.
 */

const ADAPTERS = '@sssb/kit/adapters/index'
const SECURITY_PATH = '[locale]/security'
const PAGE = /^page\.(tsx?|jsx?)$/
/** A route group or a slot, which is no part of the URL. */
const NOT_IN_URL = /^(\(.*\)|@.*)$/
const TURNS_AWAY_IMPORTS: ReadonlySet<string> = new Set(['redirect', 'permanentRedirect', 'unauthorized', 'forbidden'])
const TURNS_AWAY_MEMBERS: ReadonlySet<string> = new Set(['requireUser', 'requireRole'])

const parse = (file: string) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)

/** The local names `source` gives the export `name` of `module` (a value import), and `module`'s namespace names. */
function localNames(source: ts.SourceFile, module: string, name: string): { named: Set<string>; spaces: Set<string> } {
    const named = new Set<string>()
    const spaces = new Set<string>()
    for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
        if (statement.moduleSpecifier.text !== module) continue
        const clause = statement.importClause
        if (!clause || clause.isTypeOnly || !clause.namedBindings) continue
        if (ts.isNamespaceImport(clause.namedBindings)) spaces.add(clause.namedBindings.name.text)
        else {
            for (const element of clause.namedBindings.elements) {
                if (!element.isTypeOnly && (element.propertyName ?? element.name).text === name) {
                    named.add(element.name.text)
                }
            }
        }
    }
    return { named, spaces }
}

/** Whether anything in `source` matches. */
function some(source: ts.SourceFile, matches: (node: ts.Node) => boolean): boolean {
    const visit = (node: ts.Node): boolean => matches(node) || (ts.forEachChild(node, visit) ?? false)
    return visit(source)
}

/** Whether `source` reads one of `members` off the `auth` it imports from SSSB's adapters. */
function readsOfAuth(source: ts.SourceFile, members: ReadonlySet<string>): boolean {
    const { named, spaces } = localNames(source, ADAPTERS, 'auth')
    const isAuth = (node: ts.Expression) =>
        (ts.isIdentifier(node) && named.has(node.text)) ||
        (ts.isPropertyAccessExpression(node) &&
            node.name.text === 'auth' &&
            ts.isIdentifier(node.expression) &&
            spaces.has(node.expression.text))
    return some(
        source,
        (node) => ts.isPropertyAccessExpression(node) && members.has(node.name.text) && isAuth(node.expression),
    )
}

/** Whether `file` can turn a person who is not a user away from a page it wraps. */
function turnsAway(file: string): boolean {
    const source = parse(file)
    const first = source.statements[0]
    if (
        first &&
        ts.isExpressionStatement(first) &&
        ts.isStringLiteral(first.expression) &&
        first.expression.text === 'use server'
    ) {
        return false
    }
    for (const name of TURNS_AWAY_IMPORTS) {
        const { named, spaces } = localNames(source, 'next/navigation', name)
        if (named.size > 0) return true
        const onSpace = (node: ts.Node) =>
            ts.isPropertyAccessExpression(node) &&
            node.name.text === name &&
            ts.isIdentifier(node.expression) &&
            spaces.has(node.expression.text)
        if (spaces.size > 0 && some(source, onSpace)) return true
    }
    return readsOfAuth(source, TURNS_AWAY_MEMBERS)
}

/**
 * The file that turns a person away among `wrapper` and, when `deep`, the app modules it imports at any depth; or
 * undefined.
 */
function turningAway(
    wrapper: string,
    srcDir: string,
    unreadable: Map<string, string>,
    deep: boolean,
): string | undefined {
    const resolve = resolverFor(srcDir)
    const queue = [wrapper]
    const seen = new Set(queue)
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
        try {
            if (turnsAway(file)) return file
            if (!deep) continue
            for (const specifier of loadedSpecifiers(file)) {
                const local = resolve(specifier, file)
                if (local !== undefined && /\.[cm]?[jt]sx?$/.test(local) && !seen.has(local)) {
                    seen.add(local)
                    queue.push(local)
                }
            }
        } catch (error) {
            unreadable.set(file, (error as Error).message)
        }
    }
    return undefined
}

/** What the check finds: the walk's size, the pages at the security path, and what is wrong with them. */
export function secondFactorPageGaps(appDir: string): {
    walked: number
    pages: string[]
    /** Security pages that never read `auth.pendingSecondFactor`. */
    unread: string[]
    /** Security pages that require a user themselves. */
    requiring: string[]
    /** Each layout or template above a security page that can turn the person away, with the file that does it. */
    guarded: string[]
    unreadable: string[]
} {
    const srcDir = path.join(appDir, 'src')
    const appRoot = path.join(srcDir, 'app')
    const unreadable = new Map<string, string>()
    const rel = (file: string) => relativeTo(appDir, file)
    if (!isDirectory(appRoot)) return { walked: 0, pages: [], unread: [], requiring: [], guarded: [], unreadable: [] }
    const files = renderingFiles(appRoot, unreadable)
    const pages = files.filter(
        (file) =>
            PAGE.test(path.basename(file)) &&
            path
                .relative(appRoot, path.dirname(file))
                .split(path.sep)
                .filter((segment) => !NOT_IN_URL.test(segment))
                .join('/') === SECURITY_PATH,
    )
    const unread = pages.filter((page) => !readsOfAuth(parse(page), new Set(['pendingSecondFactor'])))
    const requiring = pages.filter((page) => readsOfAuth(parse(page), TURNS_AWAY_MEMBERS))
    // The root layout's and the locale layout's directories.
    const shared = new Set([appRoot, path.join(appRoot, '[locale]')])
    const guarded = pages.flatMap((page) =>
        wrappersOf(page, appRoot, unreadable).flatMap((wrapper) => {
            const by = turningAway(wrapper, srcDir, unreadable, !shared.has(path.dirname(wrapper)))
            return by === undefined ? [] : [by === wrapper ? rel(wrapper) : `${rel(wrapper)} (through ${rel(by)})`]
        }),
    )
    return {
        walked: files.length,
        pages: pages.map(rel),
        unread: unread.map(rel),
        requiring: requiring.map(rel),
        guarded,
        unreadable: [...unreadable].map(([file, why]) => `${rel(file)}: ${why}`),
    }
}

export const secondFactorPage: CheckImpl = {
    tests: {
        "the app's src/app is really walked": ({ appDir }) => {
            const { walked, unreadable } = secondFactorPageGaps(appDir)
            expect(walked, `no page or layout found under ${path.join(appDir, 'src', 'app')}`).toBeGreaterThan(0)
            expect(unreadable, 'these files or directories could not be read').toEqual([])
        },
        'a page serves /[locale]/security, whatever its route groups': ({ appDir }) => {
            expect(
                secondFactorPageGaps(appDir).pages.length,
                'no page serves /[locale]/security, where a person whose session lacks a required second factor sets ' +
                    'one up: add src/app/[locale]/(account)/security/page.tsx (the generated app has it), or opt out ' +
                    "of 'second-factor-page' with the reason",
            ).toBeGreaterThan(0)
        },
        'the security page reads auth.pendingSecondFactor': ({ appDir }) => {
            const { unread, requiring } = secondFactorPageGaps(appDir)
            expect(
                unread,
                'these serve /[locale]/security but never read auth.pendingSecondFactor from ' +
                    `${ADAPTERS} (read it in the page file itself), so a person whose session lacks a required second ` +
                    'factor is turned away',
            ).toEqual([])
            expect(
                requiring,
                'these read auth.requireUser or auth.requireRole, which refuse a person whose session lacks a ' +
                    'required second factor: read auth.getCurrentUser, then auth.pendingSecondFactor',
            ).toEqual([])
        },
        'no layout or template above the security page turns away a person who is not a user': ({ appDir }) => {
            expect(
                secondFactorPageGaps(appDir).guarded,
                'these wrap the security page and can redirect or refuse a person who is not a user, as one whose ' +
                    'session lacks a required second factor is: move the page out of their group (to ' +
                    'src/app/[locale]/(account)/security)',
            ).toEqual([])
        },
    },
}
