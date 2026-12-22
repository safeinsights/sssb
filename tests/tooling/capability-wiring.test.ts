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

/** An export whose name ends in an HTTP verb is a route handler: an app mounts it as that verb, in one line. */
const ROUTE_HANDLER = /^[a-z][A-Za-z0-9]*(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/

const exportsMap: Record<string, string> = JSON.parse(readFileSync(path.join(KIT, 'package.json'), 'utf8')).exports

/** The source file a published subpath resolves to, read from its source where the map points at the build. */
function sourceOf(target: string): string | null {
    const built = /^\.\/dist\/(.+)\.js$/.exec(target)
    const file = built ? `./src/${built[1]}.ts` : target
    return /\.tsx?$/.test(file) ? path.join(KIT, file) : null
}

/** Every name a TypeScript module exports (values and types), following `export *` from relative modules. */
function exportedNames(file: string, seen = new Set<string>()): Set<string> {
    const names = new Set<string>()
    if (seen.has(file)) return names
    seen.add(file)
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    for (const statement of source.statements) {
        if (ts.isExportDeclaration(statement)) {
            const clause = statement.exportClause
            if (clause && ts.isNamedExports(clause)) {
                for (const element of clause.elements) names.add(element.name.text)
            } else if (!clause && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
                const specifier = statement.moduleSpecifier.text
                if (!specifier.startsWith('.')) continue
                const base = path.resolve(path.dirname(file), specifier)
                const target = ['.ts', '.tsx', '/index.ts'].map((ext) => base + ext).find((f) => existsSync(f))
                if (target) for (const name of exportedNames(target, seen)) names.add(name)
            }
            continue
        }
        const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : []
        if (!modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue
        if (modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) {
            names.add('default')
        } else if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
                if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text)
            }
        } else if (
            (ts.isFunctionDeclaration(statement) ||
                ts.isClassDeclaration(statement) ||
                ts.isInterfaceDeclaration(statement) ||
                ts.isTypeAliasDeclaration(statement) ||
                ts.isEnumDeclaration(statement)) &&
            statement.name
        ) {
            names.add(statement.name.text)
        }
    }
    return names
}

/** What each published TypeScript subpath of the kit exports, by its specifier (`@sssb/kit/server-lib/team-handlers`). */
const published = new Map<string, Set<string>>()
for (const [key, target] of Object.entries(exportsMap)) {
    const file = sourceOf(target)
    if (key.startsWith('./') && file) published.set(KIT_PREFIX + key.slice(2), exportedNames(file))
}

/** Every route handler the kit publishes, as `<specifier>#<name>`. */
const kitRouteHandlers = [...published].flatMap(([specifier, names]) =>
    [...names].filter((name) => ROUTE_HANDLER.test(name)).map((name) => `${specifier}#${name}`),
)

const kitNamesOf = (capability: Capability): readonly KitNames[] => [
    ...(capability.handlers ?? []),
    ...(capability.components ?? []),
]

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
    for (const command of capability.commands ?? []) {
        if (!existsSync(path.join(COMMANDS, `${command}.md`))) {
            problems.push(`${at} names the plugin command /sssb:${command}, which plugins/sssb/commands does not hold`)
        }
    }
    if ('mounts' in capability.starter) {
        const modules = kitNamesOf(capability).map(({ module }) => module)
        if (capability.starter.mounts.length === 0) problems.push(`${at} says the starter mounts it, at no path`)
        for (const mount of capability.starter.mounts) {
            const file = path.join(STARTER, mount)
            if (!existsSync(file)) {
                problems.push(`${at} says the starter mounts it at ${mount}, which does not exist`)
                continue
            }
            const text = readFileSync(file, 'utf8')
            if (!modules.some((module) => text.includes(`'${module}'`))) {
                problems.push(`${at} says the starter mounts it at ${mount}, which names none of its kit modules`)
            }
        }
    } else if (capability.starter.omitted.trim() === '') {
        problems.push(`${at} says the starter leaves it out, without saying why`)
    }
    return problems
}

/** Every `route.ts` under a directory. */
function routeFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
        const full = path.join(dir, entry)
        if (statSync(full).isDirectory()) return routeFiles(full)
        return entry === 'route.ts' ? [full] : []
    })
}

/** The kit route handlers a route file imports or re-exports, as `<specifier>#<name>`. */
function mountedHandlers(file: string): string[] {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const found: string[] = []
    for (const statement of source.statements) {
        const specifier =
            (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
            statement.moduleSpecifier &&
            ts.isStringLiteral(statement.moduleSpecifier)
                ? statement.moduleSpecifier.text
                : null
        if (!specifier?.startsWith(KIT_PREFIX)) continue
        const elements = ts.isImportDeclaration(statement)
            ? statement.importClause?.namedBindings && ts.isNamedImports(statement.importClause.namedBindings)
                ? statement.importClause.namedBindings.elements
                : []
            : statement.exportClause && ts.isNamedExports(statement.exportClause)
              ? statement.exportClause.elements
              : []
        for (const element of elements) {
            const name = (element.propertyName ?? element.name).text
            if (ROUTE_HANDLER.test(name)) found.push(`${specifier}#${name}`)
        }
    }
    return found
}

describe('the capability wiring registry (safeinsights/sssb#864)', () => {
    it('has unique kebab-case ids', () => {
        const ids = capabilities.map(({ id }) => id)
        expect(ids.filter((id) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))).toEqual([])
        expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([])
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
        for (const file of routeFiles(path.join(STARTER, 'src/app'))) {
            const mount = path.relative(STARTER, file).split(path.sep).join('/')
            for (const handler of mountedHandlers(file)) {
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
