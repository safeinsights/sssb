import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { build, type Plugin } from 'esbuild'
import ts from 'typescript'
import { beforeAll, describe, expect, it } from 'vitest'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * The jobs seam's settings live apart from its handlers (safeinsights/sssb#1267): `src/app-config/job-settings.ts`,
 * which `jobs.ts` re-exports. `jobs.ts` loads every handler, so anything declared there sits beside whatever a handler
 * loads, and anyone who imports from it gets all of that too.
 *
 * Shown on the generated app's shape: the starter's own files, given a first job whose handler calls a kit lookup, as
 * the guide tells it to, and a `teamSchedules` entry passed to the static demo. The conformance suite's
 * `org-id-sources` check names an empty list or a `Map` beside a lookup, so what this holds for it is that the starter's
 * `jobs.ts` declares the registrations alone; the check's verdict on that shape is its own test's, in @sssb/kit.
 */
const REPO = path.resolve(__dirname, '../..')
const STARTER = path.join(REPO, 'apps/starter')

/** The seam module the maps are declared in and the demo imports them from. */
const SETTINGS = 'job-settings'

/** Bare specifiers that are not the workspace's own stay external. */
const workspaceOnly: Plugin = {
    name: 'workspace-only',
    setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (args) =>
            /^(@sssb\/|@\/)/.test(args.path) ? undefined : { path: args.path, external: true },
        )
    },
}

/** The modules esbuild bundles from `entry` for an app at `appDir`, dynamic imports included, app paths relative to it. */
async function bundled(appDir: string, entry: string): Promise<string[]> {
    const tsconfig = path.join(makeTestTmpDir('job-settings-'), 'tsconfig.json')
    writeFileSync(
        tsconfig,
        JSON.stringify({
            compilerOptions: {
                jsx: 'react-jsx',
                // An import without `type` stays in the bundle even when only a type is used, as `org-id-sources`
                // reads it: `import { AppJobKind } from './jobs'` in job-settings would load every handler for it.
                verbatimModuleSyntax: true,
                paths: {
                    '@/*': [path.join(appDir, 'src/*')],
                    '@sssb/app-config/*': [path.join(appDir, 'src/app-config/*')],
                    '@sssb/kit/*': [path.join(REPO, 'packages/kit/src/*')],
                },
            },
        }),
    )
    const result = await build({
        entryPoints: [path.join(appDir, entry)],
        absWorkingDir: appDir,
        bundle: true,
        write: false,
        platform: 'browser',
        format: 'esm',
        metafile: true,
        logLevel: 'silent',
        tsconfig,
        plugins: [workspaceOnly],
    })
    return Object.keys(result.metafile.inputs).filter((input) => !input.startsWith('workspace-only:'))
}

function edit(file: string, before: string, after: string): void {
    const text = readFileSync(file, 'utf8')
    expect(text.split(before), `${file} holds ${before} once`).toHaveLength(2)
    writeFileSync(
        file,
        text.replace(before, () => after),
    )
}

const append = (file: string, text: string) => writeFileSync(file, readFileSync(file, 'utf8') + text)

/** The names a module's own top-level statements declare. */
function declared(file: string): string[] {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    return source.statements.flatMap((statement) =>
        ts.isVariableStatement(statement)
            ? statement.declarationList.declarations.map((declaration) => declaration.name.getText(source))
            : [],
    )
}

/** The starter with a nightly job added by the guide. */
function appWithAJob(): string {
    const app = makeTestTmpDir('job-settings-')
    for (const dir of ['src', 'config', 'messages'])
        cpSync(path.join(STARTER, dir), path.join(app, dir), { recursive: true })
    mkdirSync(path.join(app, 'src/jobs'))
    writeFileSync(
        path.join(app, 'src/jobs/nightly-sweep.ts'),
        `import { orgIdentityForId } from '@sssb/kit/db/org-lookup'
import type { JobHandler } from '@sssb/kit/ports/jobs'

export const nightlySweepHandler: JobHandler = async (_payload, ctx) => {
    if (ctx.orgId !== null) await orgIdentityForId(ctx.db, ctx.tenantId, ctx.orgId)
    return {}
}
`,
    )
    const jobs = path.join(app, 'src/app-config/jobs.ts')
    edit(jobs, 'export const appJobKinds = [] as const', "export const appJobKinds = ['nightly-sweep'] as const")
    edit(
        jobs,
        'export const appJobHandlers: Record<AppJobKind, JobHandler> = {}',
        "export const appJobHandlers: Record<AppJobKind, JobHandler> = { 'nightly-sweep': nightlySweepHandler }",
    )
    append(jobs, "import { nightlySweepHandler } from '@/jobs/nightly-sweep'\n")
    append(
        path.join(app, `src/app-config/${SETTINGS}.ts`),
        "export const teamSchedules = { 'nightly-sweep': { type: 'daily', atUtcHour: 2, atUtcMinute: 0 } } as const\n",
    )
    return app
}

/** The static demo passes `teamSchedules`, imported from the named seam module, to `useDemoWorld`. */
function passToDemo(app: string, seamModule: string): void {
    const demo = path.join(app, 'src/demo-static/app.tsx')
    edit(demo, 'secondFactor })', 'secondFactor, teamSchedules })')
    append(demo, `import { teamSchedules } from '@/app-config/${seamModule}'\n`)
}

const DEMO = 'src/demo-static/app.tsx'

/** What importing `teamSchedules` from the seam module adds to the demo's bundle. */
async function addedToDemo(app: string, seamModule: string): Promise<string[]> {
    const before = new Set(await bundled(app, DEMO))
    passToDemo(app, seamModule)
    return (await bundled(app, DEMO)).filter((input) => !before.has(input))
}

describe("a generated app's first job", () => {
    let app: string
    beforeAll(() => {
        app = appWithAJob()
    })

    it('passes its teamSchedules to the static demo, adding that one module to the bundle', async () => {
        expect(await addedToDemo(app, SETTINGS)).toEqual([`src/app-config/${SETTINGS}.ts`])
    }, 60_000)

    it("brings the handler and the kit's db modules in when the demo imports the same map from jobs.ts", async () => {
        const added = await addedToDemo(appWithAJob(), 'jobs')
        expect(added).toContain('src/jobs/nightly-sweep.ts')
        expect(added.some((input) => input.endsWith('packages/kit/src/db/org-lookup.ts'))).toBe(true)
    }, 60_000)
})

describe('each app keeps its job settings apart from its handlers', () => {
    it.each(['starter', 'showcase'])("declares the registrations alone in the %s's jobs.ts", (name) => {
        const seam = path.join(REPO, 'apps', name, 'src/app-config')
        expect(declared(path.join(seam, 'jobs.ts'))).toEqual(['appJobKinds', 'appJobHandlers', 'jobHandlers'])
        expect(readFileSync(path.join(seam, 'jobs.ts'), 'utf8')).toMatch(/^export \* from '\.\/job-settings'$/m)
    })

    it.each([
        { name: 'starter', loads: ['src/app-config/job-settings.ts'] },
        { name: 'showcase', loads: ['src/app-config/actors.ts', 'src/app-config/job-settings.ts'] },
    ])(
        "the $name's job-settings loads no handler and no db module",
        async ({ name, loads }) => {
            const inputs = await bundled(path.join(REPO, 'apps', name), 'src/app-config/job-settings.ts')
            expect(inputs.sort()).toEqual(loads)
        },
        60_000,
    )
})
