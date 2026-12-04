import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeTestTmpDir } from '../tmp-dir'
import { secondFactorPage, secondFactorPageGaps } from './second-factor-page'

/** The `second-factor-page` check on scratch apps: each case writes a small `src` tree. */

const AUTH = "import { auth } from '@sssb/kit/adapters/index'\n"
const PAGE = `${AUTH}export default async function Page() { return (await auth.pendingSecondFactor?.())?.id ?? null }\n`
const PLAIN = 'export default function Layout({ children }) { return children }\n'
const GUARD =
    `import { redirect } from 'next/navigation'\n${AUTH}` +
    "export default async function Layout({ children }) { if (!(await auth.getCurrentUser())) redirect('/in'); return children }\n"

function app(files: Record<string, string>): string {
    const appDir = makeTestTmpDir('second-factor-page-')
    for (const [rel, body] of Object.entries(files)) {
        const file = path.join(appDir, 'src', rel)
        mkdirSync(path.dirname(file), { recursive: true })
        writeFileSync(file, body)
    }
    return appDir
}

const run = (appDir: string) => {
    for (const test of Object.values(secondFactorPage.tests)) test({ appDir })
}

const ACCOUNT = 'app/[locale]/(account)/security/page.tsx'
const PROTECTED = 'app/[locale]/(protected)/security/page.tsx'

describe('second-factor-page', () => {
    it('passes a security page beside the protected group, under layouts that turn nobody away', () => {
        const appDir = app({
            'app/layout.tsx': PLAIN,
            'app/[locale]/layout.tsx': PLAIN,
            'app/[locale]/(account)/layout.tsx': PLAIN,
            'app/[locale]/(protected)/layout.tsx': GUARD,
            [ACCOUNT]: PAGE,
        })
        expect(secondFactorPageGaps(appDir).pages).toEqual([`src/${ACCOUNT}`])
        expect(() => run(appDir)).not.toThrow()
    })

    it('fails the page under the protected layout, naming the layout', () => {
        const appDir = app({ 'app/[locale]/(protected)/layout.tsx': GUARD, [PROTECTED]: PAGE })
        expect(secondFactorPageGaps(appDir).guarded).toEqual(['src/app/[locale]/(protected)/layout.tsx'])
        expect(() => run(appDir)).toThrow(/move the page out of their group/)
    })

    it('fails an app with no security page, or one elsewhere in the URL', () => {
        const elsewhere: Record<string, string>[] = [
            { 'app/[locale]/page.tsx': PAGE },
            { 'app/[locale]/account/security/page.tsx': PAGE },
            { 'app/security/page.tsx': PAGE },
        ]
        for (const files of elsewhere) {
            expect(() => run(app(files)), Object.keys(files)[0]).toThrow(/no page serves/)
        }
    })

    it('fails a page that never reads the pending person, a comment or another auth not counting', () => {
        for (const body of [
            `${AUTH}// auth.pendingSecondFactor\nexport default async function P() { return await auth.getCurrentUser() }\n`,
            "import { auth } from './mine'\nexport default async function P() { return await auth.pendingSecondFactor() }\n",
        ]) {
            expect(secondFactorPageGaps(app({ [ACCOUNT]: body })).unread, body).toEqual([`src/${ACCOUNT}`])
        }
    })

    it('fails a layout or template above that redirects or requires a user, directly or through an app module', () => {
        const REQUIRES = `${AUTH}export default async function L({ children }) { await auth.requireUser(); return children }\n`
        const cases: Record<string, Record<string, string>> = {
            'src/app/[locale]/layout.tsx': { 'app/[locale]/layout.tsx': GUARD },
            'src/app/[locale]/(account)/layout.tsx': { 'app/[locale]/(account)/layout.tsx': REQUIRES },
            'src/app/[locale]/(account)/template.tsx': { 'app/[locale]/(account)/template.tsx': GUARD },
            'src/app/[locale]/(account)/layout.tsx (through src/lib/gate.tsx)': {
                'app/[locale]/(account)/layout.tsx': "import { Gate } from '@/lib/gate'\nexport default Gate\n",
                'lib/gate.tsx':
                    "import * as nav from 'next/navigation'\nexport function Gate() { nav.permanentRedirect('/in') }\n",
            },
        }
        for (const [named, files] of Object.entries(cases)) {
            expect(secondFactorPageGaps(app({ ...files, [ACCOUNT]: PAGE })).guarded, named).toEqual([named])
        }
    })

    it("fails Next's own interrupts above the page, and a page that requires a user itself", () => {
        for (const interrupt of ['unauthorized', 'forbidden']) {
            const layout = `import { ${interrupt} } from 'next/navigation'\nexport default function L() { ${interrupt}() }\n`
            const appDir = app({ 'app/[locale]/(account)/layout.tsx': layout, [ACCOUNT]: PAGE })
            expect(secondFactorPageGaps(appDir).guarded, interrupt).toEqual(['src/app/[locale]/(account)/layout.tsx'])
        }
        const requiring = `${AUTH}export default async function P() { await auth.requireUser(); return auth.pendingSecondFactor?.() }\n`
        const appDir = app({ [ACCOUNT]: requiring })
        expect(secondFactorPageGaps(appDir).requiring).toEqual([`src/${ACCOUNT}`])
        expect(() => run(appDir)).toThrow(/read auth.getCurrentUser, then auth.pendingSecondFactor/)
    })

    it('does not fail the root or locale layout for what a module it imports does elsewhere', () => {
        const appDir = app({
            'app/[locale]/layout.tsx':
                "import { theme } from '@/domain/theme'\nexport default function L({ children }) { theme(); return children }\n",
            'domain/theme.ts': `${AUTH}export const theme = () => 1\nexport const mine = () => auth.requireUser()\n`,
            [ACCOUNT]: PAGE,
        })
        expect(secondFactorPageGaps(appDir).guarded).toEqual([])
    })

    it('follows a guard the locale layout imports, wherever a group puts that layout', () => {
        const GATE =
            `import { redirect } from 'next/navigation'\n${AUTH}` +
            "export async function Gate() { if (!(await auth.getCurrentUser())) redirect('/in') }\n"
        const layout = "import { Gate } from '@/gate'\nexport default Gate\n"
        for (const dir of ['app/[locale]', 'app/(site)/[locale]']) {
            const appDir = app({ [`${dir}/layout.tsx`]: layout, 'gate.tsx': GATE, [`${dir}/security/page.tsx`]: PAGE })
            expect(secondFactorPageGaps(appDir).guarded, dir).toEqual([`src/${dir}/layout.tsx (through src/gate.tsx)`])
        }
        // A helper that only requires a user, or only redirects, is no guard of the locale layout's.
        const appDir = app({
            'app/(site)/[locale]/layout.tsx': "import { theme } from '@/theme'\nexport default theme\n",
            'theme.ts': `${AUTH}export const theme = () => 1\nexport const mine = () => auth.requireUser()\n`,
            'app/(site)/[locale]/security/page.tsx': PAGE,
            'app/(site)/[locale]/signin/page.tsx': PAGE,
        })
        expect(secondFactorPageGaps(appDir).guarded).toEqual([])
    })

    it('reads a layout that does not wrap the sign-in page strictly, wherever it stands', () => {
        const files = {
            'app/(app)/[locale]/layout.tsx': "import { Shell } from '@/shell'\nexport default Shell\n",
            'shell.tsx': `${AUTH}export async function Shell() { await auth.requireUser() }\n`,
            'app/(app)/[locale]/security/page.tsx': PAGE,
        }
        const elsewhere = app({ ...files, 'app/(site)/[locale]/signin/page.tsx': PAGE })
        expect(secondFactorPageGaps(elsewhere).guarded).toEqual([
            'src/app/(app)/[locale]/layout.tsx (through src/shell.tsx)',
        ])
        // Wrapping the sign-in page too, it cannot require a user of everyone, so the module is taken for a helper.
        const shared = app({ ...files, 'app/(app)/[locale]/signin/page.tsx': PAGE })
        expect(secondFactorPageGaps(shared).guarded).toEqual([])
    })

    it("does not count a redirect only a Server Action's body makes, in a layout or what it imports", () => {
        const HEADER =
            `import { redirect } from 'next/navigation'\n${AUTH}export async function Header() {\n` +
            "    async function leave() { 'use server'; redirect('/') }\n    void leave\n    return await auth.getCurrentUser()\n}\n"
        const appDir = app({
            'app/[locale]/layout.tsx': "import { Header } from '@/header'\nexport default Header\n",
            'app/[locale]/(account)/layout.tsx': HEADER,
            'header.tsx': HEADER,
            [ACCOUNT]: PAGE,
        })
        expect(secondFactorPageGaps(appDir).guarded).toEqual([])
    })

    it("does not count a Server Action's requireUser written in the security page", () => {
        const page = `${AUTH}export default async function P() {\n    async function save() { 'use server'; await auth.requireUser() }\n    void save\n    return auth.pendingSecondFactor?.()\n}\n`
        expect(secondFactorPageGaps(app({ [ACCOUNT]: page })).requiring).toEqual([])
    })

    it("does not read a 'use server' module's redirect: it answers an action, not the page", () => {
        const appDir = app({
            'app/[locale]/(account)/layout.tsx':
                "import { leave } from './actions'\nexport default function L({ children }) { void leave; return children }\n",
            'app/[locale]/(account)/actions.ts':
                "'use server'\nimport { redirect } from 'next/navigation'\nexport async function leave() { redirect('/') }\n",
            [ACCOUNT]: PAGE,
        })
        expect(secondFactorPageGaps(appDir).guarded).toEqual([])
    })
})
