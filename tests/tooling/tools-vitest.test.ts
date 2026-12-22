import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { workspaceAppProjects } from '../../packages/tools/src/vitest.js'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * `workspaceAppProjects` (@sssb/tools/vitest): a Vitest project per app of the workspace, from the one list every SSSB
 * tool reads (the root package.json's `sssb.apps`, else apps/*), so a root config keeps no copy of it. This repository's
 * own vitest.config.ts runs on it; a generated workspace's two configs do (packages/create/src/files.js).
 */
const REPO = path.resolve(__dirname, '../..')

describe('workspaceAppProjects', () => {
    it("makes appTestProjects' pair for each app sssb.apps names, in its order, with each app's own options", async () => {
        const seen: string[] = []
        const projects = await workspaceAppProjects({
            root: REPO,
            options: (appDir) => {
                seen.push(appDir)
                return { env: { WHICH: path.basename(appDir) } }
            },
        })
        const [showcase, starter] = [path.join(REPO, 'apps/showcase'), path.join(REPO, 'apps/starter')]
        expect(seen).toEqual([showcase, starter])
        // Each app's own project, then its route tests' (tools-vitest-routes.test.ts).
        expect(projects.map((project) => project.test?.name)).toEqual([
            'showcase',
            'showcase-routes',
            'starter',
            'starter-routes',
        ])
        expect(projects.map((project) => project.test?.root)).toEqual([showcase, showcase, starter, starter])
        expect(projects.map((project) => project.test?.env)).toEqual([
            { WHICH: 'showcase' },
            { WHICH: 'showcase' },
            { WHICH: 'starter' },
            { WHICH: 'starter' },
        ])
        // The preset's own: each app's seam passed explicitly.
        expect(projects[2]?.resolve?.alias).toMatchObject({
            '@sssb/app-config': path.join(REPO, 'apps/starter/src/app-config'),
        })
    })

    it('names two apps whose directories share a name by their paths, as `sssb ci` labels them', async () => {
        const root = makeTestTmpDir('tools-vitest-labels-')
        writeFileSync(
            path.join(root, 'package.json'),
            JSON.stringify({ name: 'ws', sssb: { apps: ['apps/web', 'services/web', 'apps/admin'] } }),
        )
        for (const app of ['apps/web', 'services/web', 'apps/admin']) {
            mkdirSync(path.join(root, app), { recursive: true })
            writeFileSync(path.join(root, app, 'package.json'), JSON.stringify({ name: app.replace('/', '-') }))
            // The preset loads the app's own React plugin and jest-dom: the repository's, for these stand-ins.
            symlinkSync(path.join(REPO, 'node_modules'), path.join(root, app, 'node_modules'), 'dir')
        }
        const projects = await workspaceAppProjects({ root })
        expect(projects.map((project) => project.test?.name)).toEqual([
            'apps-web',
            'apps-web-routes',
            'services-web',
            'services-web-routes',
            'admin',
            'admin-routes',
        ])
        // A name `options` gives wins.
        const named = await workspaceAppProjects({
            root,
            options: (appDir) => ({ name: `x-${path.relative(root, appDir).replace('/', '-')}` }),
        })
        expect(named.map((project) => project.test?.name)).toEqual([
            'x-apps-web',
            'x-apps-web-routes',
            'x-services-web',
            'x-services-web-routes',
            'x-apps-admin',
            'x-apps-admin-routes',
        ])
    })

    it("fails two apps whose projects would share a name, naming both, since an app's route tests are `<name>-routes`", async () => {
        const root = makeTestTmpDir('tools-vitest-clash-')
        writeFileSync(
            path.join(root, 'package.json'),
            JSON.stringify({ name: 'ws', sssb: { apps: ['apps/web', 'apps/web-routes'] } }),
        )
        for (const app of ['apps/web', 'apps/web-routes']) {
            mkdirSync(path.join(root, app), { recursive: true })
            writeFileSync(path.join(root, app, 'package.json'), JSON.stringify({ name: app.replace('/', '-') }))
            symlinkSync(path.join(REPO, 'node_modules'), path.join(root, app, 'node_modules'), 'dir')
        }
        await expect(workspaceAppProjects({ root })).rejects.toThrow(
            /apps\/web and apps\/web-routes would both be the Vitest project "web-routes"/,
        )
        // Without the route projects there is no second name to clash.
        const single = await workspaceAppProjects({ root, routeProjects: false })
        expect(single.map((project) => project.test?.name)).toEqual(['web', 'web-routes'])
    })

    it('fails a workspace that names no app, and an sssb.apps entry that is not a package', async () => {
        const root = makeTestTmpDir('tools-vitest-')
        writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'ws', sssb: { apps: [] } }))
        await expect(workspaceAppProjects({ root })).rejects.toThrow(/names no app/)
        writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'ws', sssb: { apps: ['apps/gone'] } }))
        await expect(workspaceAppProjects({ root })).rejects.toThrow(
            /`sssb.apps` names apps\/gone, which is not a package/,
        )
        // With no sssb.apps, apps/* is the list: here, an empty one.
        writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'ws' }))
        mkdirSync(path.join(root, 'apps'))
        await expect(workspaceAppProjects({ root })).rejects.toThrow(/names no app/)
    })
})
