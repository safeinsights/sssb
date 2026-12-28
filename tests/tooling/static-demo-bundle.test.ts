import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'esbuild'
import { describe, expect, it } from 'vitest'

/**
 * What the static demo's bundle may contain is a property of how a module is WRITTEN, and the size budget
 * (`sssb check-demo-size`) only sees it as a total that drifts. These tests pin the shape of the
 * modules the demo imports, so a regression names its cause instead of tipping a budget a release later.
 */
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))

/** Bundles a tiny entry the way the static demo imports the module, and says what survived. */
async function bundleOf(
    entry: string,
    plugins: Plugin[] = [],
): Promise<{ code: string; validatorBytes: number; kyselyBytes: number; inputs: string[] }> {
    const result = await build({
        stdin: { contents: entry, resolveDir: REPO_ROOT, loader: 'ts' },
        bundle: true,
        write: false,
        metafile: true,
        format: 'esm',
        platform: 'browser',
        treeShaking: true,
        logLevel: 'silent',
        plugins,
    })
    const outputs = Object.values(result.metafile.outputs)
    const inputs = outputs.flatMap((output) => Object.entries(output.inputs))
    const bytesOf = (name: string) =>
        inputs
            .filter(([input]) => input.includes(`/${name}/`))
            .reduce((sum, [, { bytesInOutput }]) => sum + bytesInOutput, 0)
    return {
        code: result.outputFiles[0]!.text,
        validatorBytes: bytesOf('valibot'),
        kyselyBytes: bytesOf('kysely'),
        inputs: inputs.filter(([, { bytesInOutput }]) => bytesInOutput > 0).map(([input]) => input),
    }
}

describe('@sssb/kit/core/presets, as the static demo imports it', () => {
    // The demo imports expandPreset / resolveWorldStart / isReservedWorldStartName and never validates a
    // preset: presetProblems is the seam-conformance gate's, and runs in tests. A module-level
    // `v.strictObject(...)` is a call the bundler cannot drop, so when SSSB's own operation definitions were
    // constants it carried valibot and four schemas into every app's file:// bundle (3.2 KB on the starter,
    // which registers no preset at all). They are built by function now, and that is what this holds.
    it('carries no validator: valibot and the operation schemas stay out of the bundle', async () => {
        const { code, validatorBytes } = await bundleOf(
            "import { expandPreset, resolveWorldStart, isReservedWorldStartName } from './packages/kit/src/core/presets'\n" +
                'console.log(expandPreset, resolveWorldStart, isReservedWorldStartName)',
        )
        expect(validatorBytes).toBe(0)
        expect(code).not.toContain('abortPipeEarly') // valibot's own, so a rename of SSSB's schemas cannot hide it
        expect(code).not.toContain('strictObject')
    })

    it('still carries the validator when the conformance entry points ask for it (the probe can see it)', async () => {
        const { validatorBytes } = await bundleOf(
            "import { composePresetOperations } from './packages/kit/src/core/presets'\n" +
                'console.log(composePresetOperations([]))',
        )
        expect(validatorBytes).toBeGreaterThan(0)
    })
})

describe('an abilities seam that looks its tenant up, as the static demo bundles it', () => {
    // The kit's own rules import the app's abilities seam, and the demo runs those rules. Such a seam may look a tenant
    // or a team up with the database it is handed (`secondFactorRequiredFor`, `peopleDirectoryRecords`), and the lookups
    // once built their casts from an import of Kysely's: 38 KB in the starter's demo (safeinsights/sssb#1315).
    const seamThatImports = (lookup: string): Plugin => ({
        name: 'abilities-seam',
        setup(b) {
            b.onResolve({ filter: /^@sssb\/app-config\/abilities$/ }, () => ({ path: 'abilities', namespace: 'seam' }))
            b.onLoad({ filter: /.*/, namespace: 'seam' }, () => ({
                contents:
                    `import * as lookup from './packages/kit/src/db/${lookup}'\n` +
                    "export * from './packages/kit/test-fixture/app-config/abilities'\n" +
                    'export const secondFactorRequiredFor = (_scope, { db }) => Object.values(lookup).map((ask) => ask(db))',
                resolveDir: REPO_ROOT,
                loader: 'ts',
            }))
        },
    })
    const demoWith = (lookup: string) =>
        bundleOf("import * as abilities from '@sssb/app-config/abilities'\nconsole.log(abilities)", [
            seamThatImports(lookup),
        ])

    it.each(['tenant-lookup', 'org-lookup', 'session-scope'])(
        'carries no Kysely for @sssb/kit/db/%s',
        async (lookup) => {
            const { inputs, kyselyBytes } = await demoWith(lookup)
            expect(inputs).toContain(`packages/kit/src/db/${lookup}.ts`)
            expect(kyselyBytes).toBe(0)
        },
    )

    it('would show it: a module that builds SQL text of its own does carry Kysely', async () => {
        expect((await demoWith('jsonb')).kyselyBytes).toBeGreaterThan(10_000)
    })
})
