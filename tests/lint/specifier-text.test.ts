import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

// The plugin is plain JavaScript; its published modules carry a `.d.ts`, this internal one does not. It is loaded by its
// file URL with the type it has, so no declaration file ships only for this test.
const { cutQueryOrHash, isRouteFile } = (await import(
    pathToFileURL(path.join(process.cwd(), 'packages/eslint-plugin/src/specifier-text.js')).href
)) as { cutQueryOrHash(text: string): string; isRouteFile(filename: string): boolean }

/**
 * The text helpers the fences run on what a linted file controls (packages/eslint-plugin/src/specifier-text.js): right
 * on the ordinary inputs, and linear on the inputs CodeQL's js/polynomial-redos names, where the regexes they replace
 * (`/[?#].*$/`, and `(^|[\\/])src[\\/]app[\\/](.*[\\/])?route\.…$`) took time quadratic in the text.
 */

/** How long `run` takes, in milliseconds. */
const timed = (run: () => unknown): number => {
    const start = performance.now()
    run()
    return performance.now() - start
}

describe('cutQueryOrHash', () => {
    it('cuts a specifier at its first ? or #, and leaves one without either alone', () => {
        expect(cutQueryOrHash('./raw.ts?raw')).toBe('./raw.ts')
        expect(cutQueryOrHash('pg#x?y')).toBe('pg')
        expect(cutQueryOrHash('./a?b#c')).toBe('./a')
        expect(cutQueryOrHash('./plain')).toBe('./plain')
        expect(cutQueryOrHash('#lib/raw')).toBe('')
        expect(cutQueryOrHash('')).toBe('')
    })

    it('stays linear on many # (or ?) before a newline', () => {
        for (const mark of ['#', '?']) {
            const text = `#${mark.repeat(200_000)}\n`
            expect(timed(() => cutQueryOrHash(text))).toBeLessThan(200)
        }
    })
})

describe('isRouteFile', () => {
    it('knows a route.* at or below src/app, and nothing else', () => {
        for (const yes of [
            'apps/web/src/app/route.ts',
            'apps/web/src/app/api/items/route.ts',
            'src/app/[locale]/feed.xml/route.mjs',
            'C:\\app\\src\\app\\api\\route.tsx',
            '/abs/src/app/(group)/x/route.cjs',
        ]) {
            expect(isRouteFile(yes), yes).toBe(true)
        }
        for (const no of [
            'apps/web/src/app/api/items/page.tsx',
            'apps/web/src/lib/route.ts',
            'apps/web/app/api/route.ts',
            'apps/web/src/app/route.json',
            'apps/web/src/approute.ts',
            'src/app',
            'route.ts',
        ]) {
            expect(isRouteFile(no), no).toBe(false)
        }
    })

    it('stays linear on src/app/ followed by many /src/app/a', () => {
        const path = `src/app/${'/src/app/a'.repeat(100_000)}`
        // Without a route at the end is the case the old regex took seconds on.
        expect(timed(() => isRouteFile(path))).toBeLessThan(200)
        expect(isRouteFile(`${path}/route.ts`)).toBe(true)
    })
})
