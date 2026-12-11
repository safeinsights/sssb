import { describe, expect, it } from 'vitest'
import { lint } from './lint-text'

/**
 * `sssb/no-unfenced-import` (safeinsights/sssb#336): the app's fences on the raw db handle, process.env and the
 * request's own origin hold in src/ and config/, and the vendor and real-adapter bans spare infra/ and tests/contract/.
 * A module in src/ or config/ that imported code of the app from outside them (a `lib/`, infra/, tests/, a root tool
 * config) would hand a route whatever that code did, with every fence green. So it imports none, however it loads it.
 */
const RULE = 'sssb/no-unfenced-import'
// The rule finds the app by its package.json and src/ on disk, so its files are linted where an app is: the starter's.
const APP = 'apps/starter'
const fired = async (file: string, code: string) => (await lint(file, code)).filter((f) => f.rule === RULE)
const forms = (to: string): [string, string][] => [
    ['an import declaration', `import { x } from '${to}'\nexport { x }\n`],
    ['a re-export', `export { x } from '${to}'\n`],
    ['export *', `export * from '${to}'\n`],
    ['import()', `export const load = () => import('${to}')\n`],
    ['require()', `export const t = require('${to}')\n`],
    ['import = require()', `import t = require('${to}')\nexport { t }\n`],
    ['a side-effect import', `import '${to}'\n`],
]
const ROUTE = `${APP}/src/app/api/zz/route.ts`

describe(RULE, () => {
    it.each(forms('../../../../lib/raw'))('refuses a module beside src/ by %s', async (_, code) => {
        const findings = await fired(ROUTE, code)
        expect(findings).toHaveLength(1)
        expect(findings[0]!.message).toContain('loads lib/raw, code of the app outside src/ and config/')
    })

    it.each([
        ['a vendor carve-out, infra/', '../../../../infra/stack'],
        ['a vendor carve-out, tests/contract/', '../../../../tests/contract/db.ts'],
        ['an e2e helper', '../../../../tests/e2e/support/world'],
        ['a root tool config', '../../../../playwright.config'],
        ['a script', '../../../../scripts/seed.mjs'],
        ['the app root itself', '../../../..'],
        ['a path through the @/ alias', '@/../lib/raw'],
        ['a query on the path', '../../../../lib/raw?raw'],
    ])('refuses %s', async (_, to) => {
        expect(await fired(ROUTE, `import { x } from '${to}'\nexport { x }\n`)).toHaveLength(1)
    })

    it('holds in config/ too, which src/ imports', async () => {
        expect(await fired(`${APP}/config/params.ts`, "export { x } from '../lib/raw'\n")).toHaveLength(1)
        expect(await fired(`${APP}/config/params.ts`, "export { x } from '../infra/stack'\n")).toHaveLength(1)
    })

    it('leaves src/, config/, a type-only import, data files and packages alone', async () => {
        for (const code of [
            "import { x } from '../../../domain/x'\nexport { x }\n",
            "import { x } from '@/domain/x'\nexport { x }\n",
            "import { APP_SLUG } from '../../../../config/app'\nexport { APP_SLUG }\n",
            "import type { T } from '../../../../lib/raw'\nexport type U = T\n",
            "export type { T } from '../../../../infra/stack'\n",
            "export type T = import('../../../../lib/raw').T\n",
            "import { type T } from '@/domain/x'\nexport type U = T\n",
            "import en from '../../../../messages/en.json'\nexport { en }\n",
            "import '../../../../styles/global.css'\n",
            "import logo from '../../../../public/logo.svg'\nexport { logo }\n",
            "import { z } from 'zod'\nexport { z }\n",
            "import { auth } from '@sssb/kit/adapters/index'\nexport { auth }\n",
        ]) {
            expect(await fired(ROUTE, code), code).toEqual([])
        }
    })

    it("leaves a path out of the app alone (a workspace package's is its own)", async () => {
        expect(await fired(ROUTE, "export { x } from '../../../../../../packages/zz/src/x'\n")).toEqual([])
    })

    it('leaves tests and stories, and modules outside src/ and config/, free to import their helpers', async () => {
        for (const file of [
            `${APP}/src/domain/zz.test.ts`,
            `${APP}/src/components/zz.stories.tsx`,
            `${APP}/tests/e2e/zz.spec.ts`,
            `${APP}/infra/zz.ts`,
            `${APP}/scripts/zz.ts`,
        ]) {
            expect(await fired(file, "export { x } from '../../lib/raw'\n"), file).toEqual([])
        }
    })
})
