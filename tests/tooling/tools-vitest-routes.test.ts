import { spawn } from 'node:child_process'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { appTestProject, appTestProjects, workspaceAppProjects } from '../../packages/tools/src/vitest.js'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * Route tests run in Node (safeinsights/sssb#1161). happy-dom drops the `sec-*` request headers, so a route test that
 * sends `sec-fetch-site: cross-site` and expects the cross-site guard's 403 got a 200 under it, which says nothing
 * about the cause. The preset makes a project for each app's route tests, `<name>-routes`, in Node; the app's own,
 * `<name>`, keeps happy-dom and leaves those tests out.
 *
 * The first case is the preset's shape. The second runs a real `vitest run` over a scratch workspace whose route test
 * has no pragma, and is the one that FAILED before the change: the header it sends was gone by the time it read it.
 */
const REPO = path.resolve(import.meta.dirname, '../..')
const PRESET = path.join(REPO, 'packages/tools/src/vitest.js')
const VITEST = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs')
const CHILD_TIMEOUT = 120_000
const STARTER = path.join(REPO, 'apps/starter')

describe('the preset’s route-test project', () => {
    it('is a Node project for the app’s route tests, and the app’s own leaves them out', async () => {
        const [app, routes] = await appTestProjects({ appDir: STARTER })
        expect(app?.test?.name).toBe('starter')
        expect(app?.test?.environment).toBe('happy-dom')
        expect(routes?.test?.name).toBe('starter-routes')
        expect(routes?.test?.environment).toBe('node')
        expect(routes?.test?.include).toEqual(['src/app/api/**/*.test.{ts,tsx}', 'src/app/**/route.test.{ts,tsx}'])
        // What one runs, the other leaves out; and the Node project is the same app: its seam, setup and timeout.
        expect(app?.test?.exclude).toEqual(expect.arrayContaining(routes?.test?.include ?? []))
        expect(routes?.resolve?.alias).toEqual(app?.resolve?.alias)
        expect(routes?.test?.setupFiles).toEqual(app?.test?.setupFiles)
        expect(routes?.test?.testTimeout).toBe(app?.test?.testTimeout)
    })

    it('keeps `include` for the app’s own project, and `appTestProject` as the one project that runs everything', async () => {
        const [app, routes] = await appTestProjects({ appDir: STARTER, include: ['tests/extra/**/*.test.ts'] })
        expect(app?.test?.include).toEqual(['src/**/*.test.{ts,tsx}', 'tests/extra/**/*.test.ts'])
        expect(routes?.test?.include).not.toContain('tests/extra/**/*.test.ts')
        const single = await appTestProject({ appDir: STARTER })
        expect(single.test?.environment).toBe('happy-dom')
        expect(single.test?.include).toEqual(['src/**/*.test.{ts,tsx}'])
        expect(single.test?.exclude).toEqual(['**/node_modules/**', '**/.git/**'])
    })

    it('is one more project for each app of a workspace, and `routeProjects: false` leaves it out', async () => {
        const withRoutes = await workspaceAppProjects({ root: REPO })
        expect(withRoutes.map((project) => project.test?.name)).toEqual([
            'showcase',
            'showcase-routes',
            'starter',
            'starter-routes',
        ])
        const without = await workspaceAppProjects({ root: REPO, routeProjects: false })
        expect(without.map((project) => project.test?.name)).toEqual(['showcase', 'starter'])
    })
})

describe('a route test with no pragma', () => {
    it(
        'sees the `sec-fetch-site` it sends, and a page test still has its DOM',
        async () => {
            const root = makeTestTmpDir('tools-vitest-routes-')
            const app = path.join(root, 'apps/web')
            mkdirSync(path.join(app, 'src/app/api/things'), { recursive: true })
            mkdirSync(path.join(app, 'src/app/[locale]'), { recursive: true })
            mkdirSync(path.join(app, 'src/components'), { recursive: true })
            writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'ws', sssb: { apps: ['apps/web'] } }))
            writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'web' }))
            // The preset loads the app's own React plugin and jest-dom: the repository's, for this stand-in.
            symlinkSync(path.join(REPO, 'node_modules'), path.join(app, 'node_modules'), 'dir')
            const header = `{ method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } }`
            writeFileSync(
                path.join(app, 'src/app/api/things/route.test.ts'),
                `import { expect, it } from 'vitest'\n` +
                    `it('route: keeps the header it sends, in Node', () => {\n` +
                    `    expect(new Request('http://localhost/api/things', ${header}).headers.get('sec-fetch-site')).toBe('cross-site')\n` +
                    `    expect(typeof document).toBe('undefined')\n})\n`,
            )
            for (const page of ['src/app/[locale]/page.test.tsx', 'src/components/card.test.tsx']) {
                writeFileSync(
                    path.join(app, page),
                    `import { expect, it } from 'vitest'\n` +
                        `it('${page.split('/').at(-1)}: still has a DOM', () => expect(typeof document).toBe('object'))\n`,
                )
            }
            writeFileSync(
                path.join(root, 'vitest.config.mjs'),
                `import { workspaceAppProjects } from ${JSON.stringify(PRESET)}\n` +
                    // The app's `node_modules` is this repository's, which Vite's file server does not reach from here.
                    `const projects = await workspaceAppProjects({ root: ${JSON.stringify(root)} })\n` +
                    `const server = { fs: { allow: [${JSON.stringify(REPO)}, ${JSON.stringify(root)}] } }\n` +
                    `export default { test: { projects: projects.map((project) => ({ ...project, server })) } }\n`,
            )
            const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' }
            for (const key of Object.keys(env)) if (key.startsWith('VITEST')) delete env[key]
            const { status, output } = await new Promise<{ status: number | null; output: string }>(
                (resolve, reject) => {
                    const child = spawn(process.execPath, [VITEST, 'run', '--reporter=verbose'], { cwd: root, env })
                    let text = ''
                    child.stdout.on('data', (chunk: Buffer) => (text += chunk.toString()))
                    child.stderr.on('data', (chunk: Buffer) => (text += chunk.toString()))
                    child.on('error', reject)
                    child.on('close', (code) => resolve({ status: code, output: text }))
                },
            )
            expect(output).toMatch(/\|web-routes\|.*route: keeps the header it sends, in Node/)
            expect(output).toMatch(/\|web\|.*page\.test\.tsx: still has a DOM/)
            expect(output).toMatch(/\|web\|.*card\.test\.tsx: still has a DOM/)
            expect(status, output).toBe(0)
        },
        CHILD_TIMEOUT,
    )
})
