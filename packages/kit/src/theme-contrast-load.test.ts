// @vitest-environment node
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { makeTestTmpDir } from './testing/tmp-dir'

/**
 * `@sssb/kit/theme-contrast` is for a tool or a script that builds a brand (safeinsights/sssb#1247), so it must load and
 * judge in plain Node: no Vitest, no seam or seed, nothing of the server's. Read from esbuild's account of what it
 * bundled, and then run.
 */
describe('@sssb/kit/theme-contrast outside a test run', () => {
    it('bundles with no test runner, seam or server module, and judges a theme in plain Node', async () => {
        const { build } = await import('esbuild')
        const built = await build({
            stdin: {
                contents: `
                    import { themeContrastFailures } from './theme-contrast'
                    const fails = themeContrastFailures({ other: { sssbAvatar: '#f1f3f5' } })
                    process.stdout.write(JSON.stringify(fails.map((failure) => failure.control)))
                `,
                resolveDir: import.meta.dirname,
                loader: 'ts',
            },
            bundle: true,
            platform: 'node',
            format: 'cjs',
            write: false,
            metafile: true,
            logLevel: 'silent',
        })
        const inputs = Object.keys(built.metafile.inputs)
        expect(inputs.some((input) => input.endsWith('theme-contrast-pairs.ts'))).toBe(true)
        expect(
            inputs.filter((input) => /node_modules\/(vitest|@vitest|server-only|next)\/|app-config|seed/.test(input)),
        ).toEqual([])

        const file = path.join(makeTestTmpDir('sssb-theme-contrast-'), 'judge.cjs')
        await writeFile(file, built.outputFiles[0]!.text)
        const { stdout } = await promisify(execFile)(process.execPath, [file])
        expect(JSON.parse(stdout)).toContain('user menu initials')
    }, 60_000)
})
