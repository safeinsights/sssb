import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { capabilities, type Capability, type KitNames } from './capability-wiring'

/**
 * The capability wiring registry (`capability-wiring.ts`, safeinsights/sssb#864) against the tree. A capability that
 * lands with wiring only the reference app has sends an adopter's agent to copy it; this fails the change that ships
 * one without a one-line handler or a plugin command, or without saying which issue will give it one.
 */
const REPO = path.resolve(__dirname, '../..')
const KIT = path.join(REPO, 'packages/kit')
const STARTER = path.join(REPO, 'apps/starter')
const COMMANDS = path.join(REPO, 'plugins/sssb/commands')
const KIT_PREFIX = '@sssb/kit/'

/** A name that ends in an HTTP verb (`inviteToTeamPOST`, or `POST` alone) is a route handler, mounted as that verb. */
const ROUTE_HANDLER = /^(?:[a-z][A-Za-z0-9]*)?(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/
const VERB = /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/

const exportsMap: Record<string, unknown> = JSON.parse(readFileSync(path.join(KIT, 'package.json'), 'utf8')).exports

/** A published target that is data, never code: no route handler can hide in it. */
const DATA_TARGET = /\.(?:json|md|css)$/

/** The source file a published subpath resolves to, read from its source where the map points at the build. */
function sourceOf(target: string): string | null {
    const built = /^\.\/dist\/(.+)\.js$/.exec(target)
    const file = built ? `./src/${built[1]}.ts` : target
    return /\.tsx?$/.test(file) ? path.join(KIT, file) : null
}

const parse = (file: string) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
const stringSpecifier = (node: ts.Expression | undefined) => (node && ts.isStringLiteral(node) ? node.text : null)
const hasModifier = (node: ts.Node, kind: ts.SyntaxKind) =>
    ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === kind)

/** A relative module specifier resolved as TypeScript's bundler resolution would, or null. */
function resolveRelative(from: string, specifier: string): string | null {
    const base = path.resolve(path.dirname(from), specifier.replace(/\.(?:m?js|jsx)$/, ''))
    const candidates = ['.ts', '.tsx', '/index.ts', '/index.tsx'].map((ext) => base + ext)
    return candidates.find((candidate) => existsSync(candidate)) ?? null
}

interface Scanned {
    names: Set<string>
    /** Export forms the scan cannot read: a published module that uses one fails the test, so nothing hides behind it. */
    unread: string[]
}

/** Every name a TypeScript module exports (values and types), following `export *` from relative modules. */
function scanExports(file: string, seen = new Set<string>()): Scanned {
    const scanned: Scanned = { names: new Set(), unread: [] }
    if (seen.has(file)) return scanned
    seen.add(file)
    const at = path.relative(REPO, file)
    for (const statement of parse(file).statements) {
        if (ts.isExportDeclaration(statement)) {
            const clause = statement.exportClause
            const specifier = stringSpecifier(statement.moduleSpecifier)
            if (clause && ts.isNamedExports(clause)) {
                for (const element of clause.elements) scanned.names.add(element.name.text)
            } else if (clause) {
                scanned.unread.push(`${at}: \`export * as ${clause.name.text}\``)
            } else if (specifier?.startsWith('.')) {
                const target = resolveRelative(file, specifier)
                if (!target) {
                    scanned.unread.push(`${at}: \`export * from '${specifier}'\`, which does not resolve`)
                    continue
                }
                const inner = scanExports(target, seen)
                for (const name of inner.names) scanned.names.add(name)
                scanned.unread.push(...inner.unread)
            } else {
                scanned.unread.push(`${at}: \`export * from '${specifier}'\`, outside the kit's own files`)
            }
            continue
        }
        if (ts.isExportAssignment(statement)) {
            scanned.names.add('default')
            continue
        }
        if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) continue
        if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) scanned.names.add('default')
        if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
                if (ts.isIdentifier(declaration.name)) scanned.names.add(declaration.name.text)
                else scanned.unread.push(`${at}: a destructured \`export const\``)
            }
        } else if (
            (ts.isFunctionDeclaration(statement) ||
                ts.isClassDeclaration(statement) ||
                ts.isInterfaceDeclaration(statement) ||
                ts.isTypeAliasDeclaration(statement) ||
                ts.isEnumDeclaration(statement)) &&
            statement.name
        ) {
            scanned.names.add(statement.name.text)
        }
    }
    return scanned
}

/** What each published TypeScript subpath of the kit exports, by its specifier (`@sssb/kit/server-lib/team-handlers`). */
const published = new Map<string, Set<string>>()
const unreadExports: string[] = []
/** A published subpath whose source this scan cannot find (a conditional target, a `.js` file of the source's own). */
const unreadTargets: string[] = []
for (const [key, target] of Object.entries(exportsMap)) {
    if (!key.startsWith('./') || (typeof target === 'string' && DATA_TARGET.test(target))) continue
    const file = typeof target === 'string' ? sourceOf(target) : null
    if (!file || !existsSync(file)) {
        unreadTargets.push(`${key}: ${JSON.stringify(target)}`)
        continue
    }
    const scanned = scanExports(file)
    published.set(KIT_PREFIX + key.slice(2), scanned.names)
    unreadExports.push(...scanned.unread)
}

/** Every route handler the kit publishes, as `<specifier>#<name>`. */
const kitRouteHandlers = [...published].flatMap(([specifier, names]) =>
    [...names].filter((name) => ROUTE_HANDLER.test(name)).map((name) => `${specifier}#${name}`),
)

const kitNamesOf = (capability: Capability): readonly KitNames[] => [
    ...(capability.handlers ?? []),
    ...(capability.components ?? []),
]

/** Every file under a directory. */
function filesUnder(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
        const full = path.join(dir, entry)
        return statSync(full).isDirectory() ? filesUnder(full) : [full]
    })
}

const relativeToStarter = (file: string) => path.relative(STARTER, file).split(path.sep).join('/')
const starterAppFiles = filesUnder(path.join(STARTER, 'src/app')).filter((file) => /\.tsx?$/.test(file))
const starterRoutes = starterAppFiles.filter((file) => path.basename(file) === 'route.ts')
/** The starter's own code under `src`, its tests and stories aside. */
const starterSources = filesUnder(path.join(STARTER, 'src')).filter(
    (file) => /\.tsx?$/.test(file) && !/\.(?:test|stories)\.tsx?$/.test(file),
)
const verbOf = (name: string) => /(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.exec(name)?.[1]

/** The specifier of the first `import('…')` inside an expression, or null. */
function importCallSpecifier(node: ts.Node): string | null {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        return stringSpecifier(node.arguments[0])
    }
    return ts.forEachChild(node, importCallSpecifier) ?? null
}

/**
 * The kit values a file imports, as `<specifier>#<name>`: named imports and re-exports that are not type-only, and the
 * names it destructures from an `import()` of a kit module (`const { SimulatorHost } = await import('…')`).
 */
function valueImportsOf(file: string): Set<string> {
    const found = new Set<string>()
    const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
            const specifier = stringSpecifier(node.moduleSpecifier)
            const bindings = node.importClause?.namedBindings
            if (specifier?.startsWith(KIT_PREFIX) && bindings && ts.isNamedImports(bindings)) {
                for (const element of bindings.elements) {
                    if (!element.isTypeOnly) found.add(`${specifier}#${(element.propertyName ?? element.name).text}`)
                }
            }
        } else if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
            const specifier = stringSpecifier(node.moduleSpecifier)
            if (specifier?.startsWith(KIT_PREFIX) && node.exportClause && ts.isNamedExports(node.exportClause)) {
                for (const element of node.exportClause.elements) {
                    if (!element.isTypeOnly) found.add(`${specifier}#${(element.propertyName ?? element.name).text}`)
                }
            }
        } else if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer) {
            const specifier = importCallSpecifier(node.initializer)
            if (specifier?.startsWith(KIT_PREFIX)) {
                for (const element of node.name.elements) {
                    const key = element.propertyName ?? element.name
                    if (ts.isIdentifier(key)) found.add(`${specifier}#${key.text}`)
                }
            }
        }
        ts.forEachChild(node, visit)
    }
    visit(parse(file))
    return found
}
const starterValueImports = new Map(starterSources.map((file) => [relativeToStarter(file), valueImportsOf(file)]))

/** The modules a file loads by a string specifier: imports, re-exports and `import()`; never one a comment names. */
function specifiersOf(file: string): Set<string> {
    const found = new Set<string>()
    const visit = (node: ts.Node) => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
            const specifier = stringSpecifier(node.moduleSpecifier)
            if (specifier) found.add(specifier)
        } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            const specifier = stringSpecifier(node.arguments[0])
            if (specifier) found.add(specifier)
        }
        ts.forEachChild(node, visit)
    }
    visit(parse(file))
    return found
}

/**
 * The kit route handlers a route file mounts, as `<specifier>#<name>`: named imports and re-exports, a namespace
 * import's members it reads, and every handler of a module it re-exports whole.
 */
function mountedHandlers(file: string): string[] {
    const source = parse(file)
    const found: string[] = []
    const namespaces = new Map<string, string>()
    for (const statement of source.statements) {
        if (ts.isImportDeclaration(statement)) {
            const specifier = stringSpecifier(statement.moduleSpecifier)
            const bindings = statement.importClause?.namedBindings
            if (!specifier?.startsWith(KIT_PREFIX) || !bindings) continue
            if (ts.isNamespaceImport(bindings)) {
                namespaces.set(bindings.name.text, specifier)
                continue
            }
            for (const element of bindings.elements) {
                const name = (element.propertyName ?? element.name).text
                if (ROUTE_HANDLER.test(name)) found.push(`${specifier}#${name}`)
            }
        } else if (ts.isExportDeclaration(statement)) {
            const specifier = stringSpecifier(statement.moduleSpecifier)
            if (!specifier?.startsWith(KIT_PREFIX)) continue
            // A re-export mounts a handler only under its own verb (`inviteToTeamPOST as POST`): Next serves a
            // route's exports by the verb they are named, so `export *` of a kit module mounts nothing.
            const clause = statement.exportClause
            if (clause && ts.isNamedExports(clause)) {
                for (const element of clause.elements) {
                    const name = (element.propertyName ?? element.name).text
                    if (ROUTE_HANDLER.test(name) && element.name.text === verbOf(name))
                        found.push(`${specifier}#${name}`)
                }
            }
        }
    }
    const visit = (node: ts.Node) => {
        if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
            const specifier = namespaces.get(node.expression.text)
            if (specifier && ROUTE_HANDLER.test(node.name.text)) found.push(`${specifier}#${node.name.text}`)
        }
        ts.forEachChild(node, visit)
    }
    visit(source)
    return found
}

/** Every starter route's mounted kit handlers, by its path relative to the app. */
const starterMounts = new Map(starterRoutes.map((file) => [relativeToStarter(file), mountedHandlers(file)]))

/**
 * The kit values a route file's one-line verb exports call, as `<specifier>#<name>`: in
 * `export const POST = withWebhookSecret(() => scheduledTickResponse())`, both, each imported from the kit by that
 * name. How a handler that is a wrapper's result is mounted.
 */
function oneLineVerbCalls(file: string): Set<string> {
    const imported = new Map<string, string>()
    for (const key of valueImportsOf(file)) {
        const [specifier, name] = key.split('#') as [string, string]
        imported.set(name, specifier)
    }
    const calls = new Set<string>()
    for (const statement of parse(file).statements) {
        if (!ts.isVariableStatement(statement) || !hasModifier(statement, ts.SyntaxKind.ExportKeyword)) continue
        for (const declaration of statement.declarationList.declarations) {
            const initializer = declaration.initializer
            if (!ts.isIdentifier(declaration.name) || !VERB.test(declaration.name.text)) continue
            if (!initializer || !ts.isCallExpression(initializer)) continue
            const visit = (node: ts.Node) => {
                if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
                    const specifier = imported.get(node.expression.text)
                    if (specifier) calls.add(`${specifier}#${node.expression.text}`)
                }
                ts.forEachChild(node, visit)
            }
            visit(initializer)
        }
    }
    return calls
}

/** Problems with one entry: what the test reports, so a deliberate break names the entry it broke. */
function entryProblems(capability: Capability): string[] {
    const problems: string[] = []
    const at = `capability '${capability.id}'`
    const wired = (capability.handlers?.length ?? 0) + (capability.commands?.length ?? 0) > 0
    if (!wired && capability.gap === undefined) {
        problems.push(
            `${at} has neither a one-line handler nor a plugin command: give it one, or name the open issue that will as \`gap\``,
        )
    }
    if (wired && capability.gap !== undefined) {
        problems.push(`${at} has a handler or a command and still names gap #${capability.gap}: remove the gap`)
    }
    if (capability.gap !== undefined && !(Number.isInteger(capability.gap) && capability.gap > 0)) {
        problems.push(`${at} names gap ${capability.gap}, which is no issue number`)
    }
    for (const { module, names } of kitNamesOf(capability)) {
        const exported = published.get(module)
        if (!exported) {
            problems.push(`${at} names ${module}, which is not a published subpath of @sssb/kit (its exports map)`)
            continue
        }
        if (names.length === 0) problems.push(`${at} names ${module} with no exports`)
        for (const name of names) {
            if (!exported.has(name)) problems.push(`${at} names ${name}, which ${module} does not export`)
        }
    }
    // A handler that is not itself a route handler counts only as the one line a starter route mounts it in.
    const wrapperCalls = new Set(
        'mounts' in capability.starter
            ? capability.starter.mounts
                  .filter((mount) => mount.endsWith('/route.ts') && existsSync(path.join(STARTER, mount)))
                  .flatMap((mount) => [...oneLineVerbCalls(path.join(STARTER, mount))])
            : [],
    )
    for (const { module, names } of capability.handlers ?? []) {
        for (const name of names) {
            if (!ROUTE_HANDLER.test(name) && !wrapperCalls.has(`${module}#${name}`)) {
                problems.push(
                    `${at} lists ${module}#${name} as a handler: it is no route handler (named for an HTTP verb), and no starter route mounts it in a one-line \`export const <VERB> = …\``,
                )
            }
        }
    }
    const kitWords = kitNamesOf(capability).flatMap(({ module, names }) => [module, ...names])
    for (const command of capability.commands ?? []) {
        const file = path.join(COMMANDS, `${command}.md`)
        if (!existsSync(file)) {
            problems.push(`${at} names the plugin command /sssb:${command}, which plugins/sssb/commands does not hold`)
            continue
        }
        const text = readFileSync(file, 'utf8')
        // A whole module or export name, never one inside a longer one (`team` in `team-handlers`).
        const names = (word: string) =>
            new RegExp(`(?<![\\w/-])${word.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')}(?![\\w/-])`).test(text)
        if (!kitWords.some(names)) {
            problems.push(`${at} names /sssb:${command}, which names none of its kit modules or exports`)
        }
    }
    const modules = kitNamesOf(capability).map(({ module }) => module)
    if ('mounts' in capability.starter) {
        if (capability.starter.mounts.length === 0) problems.push(`${at} says the starter mounts it, at no path`)
        for (const mount of capability.starter.mounts) {
            const file = path.join(STARTER, mount)
            if (!existsSync(file)) {
                problems.push(`${at} says the starter mounts it at ${mount}, which does not exist`)
                continue
            }
            const loaded = specifiersOf(file)
            if (!modules.some((module) => loaded.has(module))) {
                problems.push(`${at} says the starter mounts it at ${mount}, which loads none of its kit modules`)
            }
        }
        const mounted = new Set([...starterMounts.values()].flat())
        for (const { module, names } of capability.handlers ?? []) {
            for (const name of names.filter((n) => ROUTE_HANDLER.test(n))) {
                if (!mounted.has(`${module}#${name}`)) {
                    problems.push(`${at} says the starter mounts it, and no starter route mounts ${module}#${name}`)
                }
            }
        }
    } else {
        if (capability.starter.omitted.trim() === '')
            problems.push(`${at} says the starter leaves it out, without saying why`)
        const listed = kitNamesOf(capability).flatMap(({ module, names }) => names.map((name) => `${module}#${name}`))
        for (const [file, imports] of starterValueImports) {
            for (const name of listed.filter((n) => imports.has(n))) {
                problems.push(`${at} says the starter leaves it out, and ${file} imports ${name}`)
            }
        }
    }
    return problems
}

describe('the capability wiring registry (safeinsights/sssb#864)', () => {
    it('has unique kebab-case ids', () => {
        const ids = capabilities.map(({ id }) => id)
        expect(ids.filter((id) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))).toEqual([])
        expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([])
    })

    it('reads every export form the kit publishes', () => {
        expect(unreadExports, 'an export form this scan cannot read: teach scanExports it').toEqual([])
        expect(unreadTargets, 'a published subpath whose source this scan cannot find: teach sourceOf it').toEqual([])
    })

    it('wires every capability with a handler or a plugin command, or names the issue that will, and every name exists', () => {
        expect(capabilities.flatMap(entryProblems)).toEqual([])
    })

    it('names every route handler the kit publishes, each in exactly one capability', () => {
        expect(kitRouteHandlers.length).toBeGreaterThan(0)
        const named = capabilities.flatMap((capability) =>
            (capability.handlers ?? []).flatMap(({ module, names }) => names.map((name) => `${module}#${name}`)),
        )
        const unnamed = kitRouteHandlers.filter((handler) => !named.includes(handler))
        const twice = named.filter((handler, index) => named.indexOf(handler) !== index)
        expect(
            unnamed,
            'a route handler @sssb/kit publishes that no capability names: add it to tests/tooling/capability-wiring.ts',
        ).toEqual([])
        expect(twice, 'a route handler named by two capabilities').toEqual([])
    })

    it("lists every starter route that mounts a kit route handler in that handler's capability", () => {
        const misplaced: string[] = []
        for (const [mount, handlers] of starterMounts) {
            for (const handler of handlers) {
                const [module, name] = handler.split('#')
                const owner = capabilities.find((capability) =>
                    (capability.handlers ?? []).some((entry) => entry.module === module && entry.names.includes(name!)),
                )
                const mounts = owner && 'mounts' in owner.starter ? owner.starter.mounts : []
                if (!mounts.includes(mount)) misplaced.push(`${mount} mounts ${handler}`)
            }
        }
        expect(misplaced, "a starter route the registry does not list among its capability's mounts").toEqual([])
    })
})
