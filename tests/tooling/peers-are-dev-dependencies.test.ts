/**
 * Every package under `packages/` declares each of its peers as a dependency or a devDependency too, at the range the
 * root declares. A peer declared only as a peer is resolved by pnpm from its range, and a lockfile keeps what it
 * resolved to while the range admits it. Dependabot moves the declarations and not the peer range, so the workspace
 * then holds two copies of a package that must be one (docs/decisions/2026-12-26-peers-are-dev-dependencies.md).
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

type Ranges = Record<string, string>
interface Manifest {
    name: string
    dependencies?: Ranges
    devDependencies?: Ranges
    peerDependencies?: Ranges
}

const REPO = fileURLToPath(new URL('../../', import.meta.url))
const read = (file: string) => JSON.parse(readFileSync(path.join(REPO, file), 'utf8')) as Manifest
const root = read('package.json')
const packages = readdirSync(path.join(REPO, 'packages')).map((dir) => read(`packages/${dir}/package.json`))

function problems(manifest: Manifest, rootManifest: Manifest): string[] {
    const own = { ...manifest.devDependencies, ...manifest.dependencies }
    const shared = { ...rootManifest.devDependencies, ...rootManifest.dependencies }
    return Object.keys(manifest.peerDependencies ?? {}).flatMap((peer) => {
        const range = own[peer]
        if (range === undefined) return [`${manifest.name}: the peer ${peer} is not a devDependency`]
        const expected = shared[peer]
        return expected === undefined || range === expected
            ? []
            : [`${manifest.name}: ${peer} is ${range}, and the root's is ${expected}`]
    })
}

describe('a package declares its peers as devDependencies too', () => {
    it('reads packages that have peers', () => {
        // Without any, the check below would pass on nothing.
        expect(packages.filter((manifest) => manifest.peerDependencies).length).toBeGreaterThan(1)
    })

    it.each(packages.map((manifest) => [manifest.name, manifest] as const))('%s', (_name, manifest) => {
        expect(problems(manifest, root)).toEqual([])
    })

    it('catches a peer declared only as a peer, and one at another range than the root', () => {
        const kit = { name: 'kit', peerDependencies: { next: '^16.0.0' } }
        const top = { name: 'root', dependencies: { next: '^16.5.3' } }
        expect(problems(kit, top)).toEqual(['kit: the peer next is not a devDependency'])
        expect(problems({ ...kit, devDependencies: { next: '^16.4.6' } }, top)).toEqual([
            "kit: next is ^16.4.6, and the root's is ^16.5.3",
        ])
        expect(problems({ ...kit, devDependencies: { next: '^16.5.3' } }, top)).toEqual([])
    })
})

describe("the kit's kysely peer range", () => {
    /** The lowest version a `^x.y.z` admits, as numbers that compare in order. */
    const lowest = (range: string) => {
        const found = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range)
        if (!found) throw new Error(`cannot read the kysely range ${range}`)
        return Number(found[1]) * 1e6 + Number(found[2]) * 1e3 + Number(found[3])
    }

    it('admits no release that sends a transaction’s waiting query after its rollback (safeinsights/sssb#1311)', () => {
        // Those are 0.29.9 and below. The behaviour is held, on the version installed here, by
        // packages/kit/src/adapters/real/late-query.contract.test.ts.
        const range = read('packages/kit/package.json').peerDependencies?.['kysely'] ?? ''
        expect(lowest(range)).toBeGreaterThanOrEqual(lowest('^0.29.10'))
    })
})
