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
 * it uses `redirect`, `permanentRedirect`, `unauthorized` or `forbidden` from `next/navigation`, or reads
 * `auth.requireUser` or `auth.requireRole`. The app modules a wrapper imports are read too, at any depth, so a guard
 * component counts. How strictly depends on whether the wrapper also wraps the sign-in page (`/[locale]/signin`; with
 * none found, the root and locale layouts are taken to). One that does not is the security page's own, and its imports
 * are read the same way as the wrapper. One that does cannot turn every signed-out visitor away without looping, and
 * imports much that has nothing to do with this page, so a module it reaches counts only when it both reads the session
 * and uses one of those from `next/navigation`. A `'use server'` module or function body is not read: it answers an
 * action, not the page.
 *
 * What it does not read: whether a redirect it finds would run for this person (a layout that redirects for another
 * reason fails too, and the app opts out by name), a redirect made any other way (a helper in a package, `notFound()`, a
 * client router, the proxy), a helper handed the user and imported under a wrapper that also wraps sign-in, what the
 * page does with what it reads, or a path alias other than `@/` and
 * `@sssb/app-config/`.
 */

const ADAPTERS = '@sssb/kit/adapters/index'
const SECURITY_PATH = '[locale]/security'
const SIGN_IN_PATH = '[locale]/signin'
const PAGE = /^page\.(tsx?|jsx?)$/
/** A route group or a slot, which is no part of the URL. */
const NOT_IN_URL = /^(\(.*\)|@.*)$/
const TURNS_AWAY_IMPORTS: ReadonlySet<string> = new Set(['redirect', 'permanentRedirect', 'unauthorized', 'forbidden'])
const TURNS_AWAY_MEMBERS: ReadonlySet<string> = new Set(['requireUser', 'requireRole'])
const SESSION_MEMBERS: ReadonlySet<string> = new Set(['getCurrentUser', 'requireUser', 'requireRole'])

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

/** Whether `node` is the directive `'use server'`. */
const isUseServer = (node: ts.Statement | undefined) =>
    node !== undefined &&
    ts.isExpressionStatement(node) &&
    ts.isStringLiteral(node.expression) &&
    node.expression.text === 'use server'

/** Whether anything in `source` matches, a Server Action's body aside. */
function some(source: ts.SourceFile, matches: (node: ts.Node) => boolean): boolean {
    const visit = (node: ts.Node): boolean => {
        if (ts.isBlock(node) && isUseServer(node.statements[0])) return false
        return matches(node) || (ts.forEachChild(node, visit) ?? false)
    }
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

/** Whether `source` uses a way `next/navigation` has to turn a person away, outside a Server Action's body. */
function interrupts(source: ts.SourceFile): boolean {
    return [...TURNS_AWAY_IMPORTS].some((name) => {
        const { named, spaces } = localNames(source, 'next/navigation', name)
        if (named.size === 0 && spaces.size === 0) return false
        return some(source, (node) =>
            ts.isIdentifier(node)
                ? named.has(node.text) && !ts.isImportSpecifier(node.parent)
                : ts.isPropertyAccessExpression(node) &&
                  node.name.text === name &&
                  ts.isIdentifier(node.expression) &&
                  spaces.has(node.expression.text),
        )
    })
}

/** Whether `file` can turn a person who is not a user away from a page it wraps. */
const turnsAway = (source: ts.SourceFile) => interrupts(source) || readsOfAuth(source, TURNS_AWAY_MEMBERS)

/** Whether `file` looks like a guard: it reads the session, and can turn the person away for what it reads. */
const guards = (source: ts.SourceFile) => interrupts(source) && readsOfAuth(source, SESSION_MEMBERS)

/**
 * The file that turns a person away among `wrapper` and the app modules it imports, at any depth, or undefined. Under a
 * wrapper that is `shared` with the sign-in page, an imported module counts only when it is a guard.
 */
function turningAway(
    wrapper: string,
    srcDir: string,
    unreadable: Map<string, string>,
    shared: boolean,
): string | undefined {
    const resolve = resolverFor(srcDir)
    const queue = [wrapper]
    const seen = new Set(queue)
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
        try {
            const source = parse(file)
            if (isUseServer(source.statements[0])) continue
            if ((shared && file !== wrapper ? guards : turnsAway)(source)) return file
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

/** The URL path of the page file `file` under `appRoot`: its directory without route groups and slots. */
const urlOf = (appRoot: string, file: string) =>
    path
        .relative(appRoot, path.dirname(file))
        .split(path.sep)
        .filter((segment) => !NOT_IN_URL.test(segment))
        .join('/')

/**
 * Whether the wrappers of `dir` also wrap a sign-in page; where the app has none the check can find, whether `dir` is
 * the root's or the locale's own.
 */
function wrapsSignIn(appRoot: string, signIns: readonly string[], dir: string): boolean {
    if (signIns.length === 0) return dir === appRoot || dir === path.join(appRoot, '[locale]')
    return signIns.some((page) => page.startsWith(dir + path.sep))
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
    const serving = (url: string) =>
        files.filter((file) => PAGE.test(path.basename(file)) && urlOf(appRoot, file) === url)
    const pages = serving(SECURITY_PATH)
    const signIns = serving(SIGN_IN_PATH)
    const unread = pages.filter((page) => !readsOfAuth(parse(page), new Set(['pendingSecondFactor'])))
    const requiring = pages.filter((page) => readsOfAuth(parse(page), TURNS_AWAY_MEMBERS))
    const guarded = pages.flatMap((page) =>
        wrappersOf(page, appRoot, unreadable).flatMap((wrapper) => {
            const by = turningAway(wrapper, srcDir, unreadable, wrapsSignIn(appRoot, signIns, path.dirname(wrapper)))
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
