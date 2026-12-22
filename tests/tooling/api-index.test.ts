import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * `@sssb/kit`'s API index (`dist/api-index.md`, safeinsights/sssb#854) is built from the exports map and the modules'
 * JSDoc by packages/kit/scripts/api-index.mjs when the package is packed (its `prepack`), and never committed. This
 * builds one into a scratch directory and reads it: a section per published subpath, and the names a module exports.
 */
const REPO = path.resolve(__dirname, '../..')
const kitManifest = JSON.parse(readFileSync(path.join(REPO, 'packages/kit/package.json'), 'utf8')) as {
    exports: Record<string, unknown>
    scripts: Record<string, string>
}

function buildIndex(): string {
    const out = path.join(makeTestTmpDir('api-index-'), 'api-index.md')
    const run = spawnSync(process.execPath, ['packages/kit/scripts/api-index.mjs', '--out', out], {
        cwd: REPO,
        encoding: 'utf8',
    })
    expect(run.status, run.stderr).toBe(0)
    return readFileSync(out, 'utf8')
}

describe("@sssb/kit's API index", () => {
    const index = buildIndex()

    it('has one section per published subpath, and none for anything else', () => {
        const subpaths = Object.keys(kitManifest.exports)
            .filter((key) => key !== '.' && key !== './package.json')
            .map((key) => `@sssb/kit/${key.slice(2)}`)
            .sort()
        const sections = [...index.matchAll(/^## `([^`]+)`$/gm)].map((match) => match[1]).sort()
        expect(sections).toEqual(subpaths)
    })

    /** The lines of one subpath's section. */
    const section = (subpath: string) =>
        index
            .split('\n## ')
            .find((part) => part.startsWith(`\`@sssb/kit/${subpath}\``))
            ?.split('\n') ?? []

    it("lists a module's exports with the first sentence of their JSDoc", () => {
        expect(section('authz/authorize')).toContainEqual(
            expect.stringMatching(/^- `authorize[(<][^`]*` \(function\): \S/),
        )
    })

    it('follows `export *`, and describes a name a module imports and exports again from where it was declared', () => {
        expect(section('core/webhook-signing')).toContainEqual(expect.stringMatching(/^- `hmacSha256Hex\(/))
        // `import type { EnrolledFactor } ...; export type { EnrolledFactor }`: a type, never a const.
        expect(section('ports/second-factor')).toContainEqual(
            expect.stringMatching(/^- `EnrolledFactor[ `][^(]*\(type\): \S/),
        )
    })

    it('describes the built subpath from its source, and a data file by what it is', () => {
        expect(section('testing/e2e').join('\n')).toMatch(/Built to/)
        expect(section('guide.md').join('\n')).toMatch(/Markdown document/)
    })

    it("gives a function's parameters and return type, and an interface's fields, on the entry's line (safeinsights/sssb#1160)", () => {
        expect(section('core/time-zone')).toContainEqual(
            expect.stringMatching(
                /^- `formatInstant\(value: string \| number \| Date, options: FormatInstantOptions\): string` \(function\): \S/,
            ),
        )
        expect(section('core/people-directory')).toContainEqual(
            expect.stringMatching(
                /^- `DirectoryEntry \{ id: string; name: string \| null; email: string \| null \}` \(interface\): \S/,
            ),
        )
    })

    it("gives the shapes an adopter's agent opened the kit's sources for (the 2026-12-21 agent trial)", () => {
        const shell = section('demo-static/shell')
        expect(shell).toContainEqual(expect.stringMatching(/^- `DemoShell\(props: DemoShellProps\)` \(function\)/))
        expect(shell).toContain(
            '  - `appRoute?: (route: string, person: SeedPerson, at: DemoShellAppRouteContext) => ReactElement | null`',
        )
        expect(section('demo-static/hash-route')).toContainEqual(
            expect.stringMatching(
                /^- `matchHashRoute<P extends string>\(pattern: P, route: string\): HashRouteMatch<P> \| null`/,
            ),
        )
        // A long parameter list is written one parameter a line, an inline options type one field a line.
        const names = section('server-lib/people-names')
        const at = names.findIndex((line) => line.startsWith('- `loadPeopleNames('))
        expect(names[at]).toMatch(
            /^- `loadPeopleNames\(deps, user, ids, options\?\): Promise<PeopleNames>` \(function\)/,
        )
        expect(names.slice(at + 1, at + 6)).toEqual([
            '  - `deps.db: DbPort`',
            "  - `deps.auth: Pick<AuthPort, 'listMembers'>`",
            '  - `user: AuthUser`',
            '  - `ids: readonly string[]`',
            '  - `options?: PeopleNamesOptions`',
        ])
        // A type built on a same-file type the module does not export shows that type's fields.
        const abilities = section('core/abilities')
        const actor = abilities.findIndex((line) => line.startsWith('- `AbilityActor =` (type)'))
        expect(abilities.slice(actor + 1, actor + 6)).toEqual(
            expect.arrayContaining(['  - `userId: string`', '  - `role: Role`', '  - `activeOrgId: string`']),
        )
    })

    it('writes overloads, unions, classes, annotated consts and private types as a caller needs them', () => {
        // Every overload, each opened when it is too long: keysetPage's second leaves orderBy optional.
        expect(section('db/keyset')).toContainEqual(
            expect.stringMatching(
                /^ {2}- overload: `keysetPage<TB extends KeysetTableName, [^`]*\(db, request, build, orderBy\?\)/,
            ),
        )
        // A union too long for its line, one alternative a line.
        const inbound = section('core/inbound-email')
        const detail = inbound.findIndex((line) => line.startsWith('- `InboundReceivedDetail =` (type)'))
        expect(inbound[detail + 1]).toBe("  - `| { outcome: 'handled' }`")
        // A class by what it extends and how it is built.
        expect(section('ports/errors')).toContainEqual(
            expect.stringMatching(/^- `LastAdminError extends PreconditionFailedError new\(message\?\)` \(class\)/),
        )
        // A const by its declared type, never its arrow function's untyped parameters.
        expect(section('server-lib/sms')).toContainEqual(expect.stringMatching(/^- `sendSms: SmsChannel` \(const\)/))
        // A same-file type the module does not export, which no other entry shows, on a `where` line.
        const headers = section('adapters/edge-headers')
        const address = headers.findIndex((line) => line.startsWith('- `clientAddress(request: HasHeaders)'))
        expect(headers[address + 1]).toBe("  - `where HasHeaders = { readonly headers: Pick<Headers, 'get'> }`")
        // An interface's members name one too, and a private type an intersection is built of is followed.
        expect(section('core/notifications')).toContainEqual(
            expect.stringMatching(/^ {2}- `where FrameworkNotificationPayloadMap\.'org\.invited': /),
        )
        expect(section('server-lib/assistant')).toContainEqual(
            expect.stringMatching(/^ {2}- `where AssistantTool \{ def: LlmToolDef; /),
        )
        expect(section('core/notifications')).toContain(
            '  - `where NotificationPayloadMap = FrameworkNotificationPayloadMap & AppNotificationPayloadMap`',
        )
        // An intersection part with no members of its own is said as what the parameter is joined with.
        expect(section('adapters/real/pending-security-screen')).toContainEqual(
            expect.stringMatching(/^ {2}- `props & Pick<SecurityScreenProps, /),
        )
        // A type too long for a line and with no members to open (a mapped type) is its printed text, a line at a time.
        const data = section('core/personal-data')
        const entry = data.findIndex((line) =>
            line.startsWith('- `PersonalDataTableEntry<Tables = AppTables> =` (type)'),
        )
        expect(data.slice(entry + 1, entry + 3)).toEqual(['  - `{`', '  - `    [T in keyof Tables & string]: {`'])
    })

    it('says an async function with no written return type answers a promise (wave-7 review)', () => {
        expect(section('testing/e2e')).toContainEqual(
            expect.stringMatching(/^- `pressNext\(page: TourPage\): Promise<\.\.\.>` \(function\): \S/),
        )
    })

    it('cuts a const value too long for its line, rather than leaving it out (wave-7 review)', () => {
        // `FrameworkAuditAction` is `(typeof FRAMEWORK_AUDIT_ACTIONS)[number]`: the value is what names its verbs.
        const line = section('core/audit').find((l) => l.startsWith('- `FRAMEWORK_AUDIT_ACTIONS'))
        expect(line).toMatch(/^- `FRAMEWORK_AUDIT_ACTIONS = \['membership\.invited', .* \.\.\.` \(const\): \S/)
    })

    it("shows an overloaded function by its overloads, never its implementation's signature", () => {
        const authz = section('authz/authorize')
        const at = authz.findIndex((line) => line.startsWith('- `authorize('))
        expect(authz[at]).toMatch(
            /^- `authorize\(actor: Actor, action: AbilityAction, subject: AbilitySubject\): void`/,
        )
        expect(authz[at + 1]).toMatch(/^ {2}- overload: `authorize\(user: AuthUser, activeOrgId: string, /)
        expect(authz.join('\n')).not.toContain('authorize(...args')
    })

    it('shows at most 12 private types under one entry, and says how many more', () => {
        const schema = section('db/schema')
        const at = schema.findIndex((line) => line.startsWith('- `DB extends AppTables` (interface)'))
        const end = schema.findIndex((line, i) => i > at && line.startsWith('- '))
        const lines = schema.slice(at + 1, end === -1 ? undefined : end)
        const types = new Set(
            lines.flatMap((line) => /^ {2}- `where (\w+)/.exec(line)?.[1] ?? []).filter((t) => t !== '...'),
        )
        expect(types.size).toBe(12)
        expect(lines).toContainEqual(expect.stringMatching(/^ {2}- `where \.\.\. \d+ more types`$/))
    })

    it('bounds what one entry prints, and says what it left out', () => {
        /** One of the script's own exports, run as the script is: in a process of its own. */
        function runScript<T>(name: 'entryLines' | 'signature', args: unknown[]): T {
            const run = spawnSync(
                process.execPath,
                [
                    '--input-type=module',
                    '-e',
                    "const kit = await import('./packages/kit/scripts/api-index.mjs'); " +
                        'const [name, args] = JSON.parse(process.argv[1]); ' +
                        'process.stdout.write(JSON.stringify(kit[name](...args)))',
                    JSON.stringify([name, args]),
                ],
                { cwd: REPO, encoding: 'utf8' },
            )
            expect(run.status, run.stderr).toBe(0)
            return JSON.parse(run.stdout) as T
        }
        const entryLines = (...args: unknown[]): string[] => runScript<string[]>('entryLines', args)
        // The cut itself: a signature keeps 100 of its lines and counts the rest.
        const cut = runScript<{ lines: string[]; more: number }>('signature', [
            '',
            '',
            Array.from({ length: 120 }, (_, i) => `m${i}: string`),
        ])
        expect([cut.lines.length, cut.more]).toEqual([100, 20])
        const many = Array.from({ length: 100 }, (_, i) => `m${i}: string`)
        const lines = entryLines('Big', 'interface', '', [
            { suffix: ` { ${many.join('; ')} }`, head: '', lines: many, more: 20, where: [], whereOpen: [] },
        ])
        expect(lines[0]).toBe('- `Big` (interface)')
        expect(lines).toHaveLength(102)
        expect(lines.at(-1)).toBe('  - ... and 20 more')
        // A signature that holds a backtick keeps its code span whole.
        expect(
            entryLines('Key', 'type', '', [
                { suffix: ' = `k:${string}`', head: '', lines: [], more: 0, where: [], whereOpen: [] },
            ]),
        ).toEqual(['- `` Key = `k:${string}` `` (type)'])
        // Every member line the real index prints fits its bound.
        for (const line of index.split('\n').filter((l) => l.startsWith('  - `'))) expect(line.length).toBeLessThan(220)
    })

    it('keeps text inside code spans as written, so a grep for it finds it', () => {
        expect(index).toContain('`erased:<uuid>`')
    })

    it('is built when the package is packed, into dist/, which ships, and a failure stops the pack', () => {
        expect(kitManifest.scripts['prepack']).toMatch(/&& node scripts\/api-index\.mjs$/)
    })
})
