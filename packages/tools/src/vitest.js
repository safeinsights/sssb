// @ts-check
// THE VITEST PRESET: one app's test project (ADR-0014 part 3), and one for every app of the workspace.
//
//     // vitest.config.ts, at the workspace root or in the app
//     import { defineConfig } from 'vitest/config'
//     import { appTestProject } from '@sssb/tools/vitest'
//     export default defineConfig({ test: { projects: [await appTestProject({ appDir: 'apps/console' })] } })
//
//     // vitest.config.ts, at the workspace root: a project for every app the root's `sssb.apps` names
//     import { workspaceAppProjects } from '@sssb/tools/vitest'
//     export default defineConfig(async () => ({ test: { projects: await workspaceAppProjects({ root: '.' }) } }))
//
// Projects per app, because the seam is a bare specifier: whatever resolves `@sssb/app-config` can name only one
// app (ADR-0012's reason for a project per app, two below). The project's root is the app, its tests are the app's colocated
// `src/**/*.test.{ts,tsx}`, it runs in happy-dom with jest-dom's matchers, and, as every SSSB builder does, it passes
// the seam explicitly (`@sssb/app-config` to the app's `src/app-config`), beside the app's own `@` alias. The React
// plugin and jest-dom are the app's own copies, loaded from the app's directory.
//
// ROUTE TESTS RUN IN NODE (safeinsights/sssb#1161). happy-dom drops the request headers a browser may not set, among
// them every `sec-*` one, so a test of a route that sends `sec-fetch-site: cross-site` and expects the cross-site
// guard's 403 would get a 200 under it. Vitest picks an environment per project (or per file, by a pragma), so the
// preset makes a second project for each app, `<name>-routes`, in Node, for the app's route tests
// (ROUTE_TEST_GLOBS), and leaves them out of the first. `appTestProjects` returns the pair, `workspaceAppProjects`
// flattens them, and `appTestProject` is still the one project that runs everything in happy-dom.
// A guard plugin (framework-guard.js) fails a test file that loads framework source from any instance but the app's.
import path from 'node:path'
import { appLabels, workspaceApps } from './app.js'
import { frameworkGuard } from './framework-guard.js'
import { importFromApp, resolveFromApp } from './kit.js'

/**
 * The first test to touch the fake database cold-migrates and seeds pglite in-process; under full-suite parallel
 * load that can exceed Vitest's 5s default and flake a unit run (which, unlike e2e, has no retry). 20s gives
 * generous headroom without masking a hung test.
 */
const TEST_TIMEOUT_MS = 20_000

/** What Vitest 4 leaves out by default, which an `exclude` of ours would otherwise replace. */
const DEFAULT_EXCLUDE = ['**/node_modules/**', '**/.git/**']

/**
 * The test files that test a route handler, relative to the app: every test under `src/app/api`, and a `route.test`
 * beside a route file anywhere else under `src/app`. A page's or a layout's test is not one: it renders, so it needs a
 * DOM.
 */
const ROUTE_TEST_GLOBS = ['src/app/api/**/*.test.{ts,tsx}', 'src/app/**/route.test.{ts,tsx}']

/**
 * One project of the app's: its tests are `include` (the app's own `src/**` ones by default) less `exclude`, run in
 * `environment`.
 * @param {import('./vitest.d.ts').AppTestProjectOptions} options
 * @param {{ environment: 'happy-dom' | 'node', include: string[], exclude: string[], name: string }} shape
 */
async function projectOf(
    { appDir, alias = {}, env, setupFiles = [], testTimeout },
    { environment, include, exclude, name },
) {
    const root = path.resolve(appDir)
    const reactPlugin = await importFromApp(root, '@vitejs/plugin-react', "the app's component tests need")
    const react = /** @type {() => import('vite').PluginOption} */ (reactPlugin['default'])
    // Checked here for a clear error, but handed to Vitest as the bare specifier: Vitest resolves a setup file from
    // the project's root (the app) with the `import` condition, and gets jest-dom's ES module. Resolved here instead,
    // through Node's `require` conditions, it would be the CommonJS build, which cannot load Vitest.
    resolveFromApp(root, '@testing-library/jest-dom/vitest', "the app's DOM assertions need")
    return {
        plugins: [frameworkGuard(root), react()],
        resolve: {
            alias: {
                '@sssb/app-config': path.join(root, 'src', 'app-config'),
                '@': path.join(root, 'src'),
                ...alias,
            },
        },
        test: {
            name,
            root,
            environment,
            include,
            exclude,
            // The scratch-directory helper's per-file cleanup, which `isolate: false` needs (./testing/tmp-dir-setup.js).
            setupFiles: ['@testing-library/jest-dom/vitest', '@sssb/tools/testing/tmp-dir-setup', ...setupFiles],
            testTimeout: testTimeout ?? TEST_TIMEOUT_MS,
            ...(env === undefined ? {} : { env }),
        },
    }
}

/** @type {import('./vitest.d.ts').appTestProject} */
export async function appTestProject(options) {
    return projectOf(options, {
        environment: 'happy-dom',
        include: ['src/**/*.test.{ts,tsx}', ...(options.include ?? [])],
        exclude: DEFAULT_EXCLUDE,
        name: options.name ?? path.basename(path.resolve(options.appDir)),
    })
}

/** @type {import('./vitest.d.ts').appTestProjects} */
export async function appTestProjects(options) {
    const name = options.name ?? path.basename(path.resolve(options.appDir))
    return [
        await projectOf(options, {
            environment: 'happy-dom',
            include: ['src/**/*.test.{ts,tsx}', ...(options.include ?? [])],
            exclude: [...DEFAULT_EXCLUDE, ...ROUTE_TEST_GLOBS],
            name,
        }),
        await projectOf(options, {
            environment: 'node',
            include: ROUTE_TEST_GLOBS,
            exclude: DEFAULT_EXCLUDE,
            name: `${name}-routes`,
        }),
    ]
}

/** @type {import('./vitest.d.ts').workspaceAppProjects} */
export async function workspaceAppProjects({ root, options = () => ({}), routeProjects = true }) {
    const workspace = path.resolve(root)
    // The one list of the workspace's apps, as `sssb doctor`, `sssb ci` and `sssb launch-json` read it: the root
    // package.json's `sssb.apps`, else every apps/<name> that is a package.
    const apps = workspaceApps(workspace)
    if (apps.length === 0) {
        throw new Error(
            `@sssb/tools/vitest: ${workspace} names no app (\`sssb.apps\` in its package.json, or apps/<name>): nothing to test`,
        )
    }
    // Each project named as `sssb ci` and `launch-json` name the app (its directory's name, or its path when two apps
    // share one): Vitest refuses two projects of one name, and `apps/web` beside `services/web` is a valid list.
    const labels = appLabels(workspace, apps)
    const projects = await Promise.all(
        apps.map((app) => {
            const appDir = path.join(workspace, app)
            const given = { name: labels.get(app), ...options(appDir), appDir }
            return routeProjects ? appTestProjects(given) : appTestProject(given).then((project) => [project])
        }),
    )
    const all = projects.flat()
    // `<app>-routes` is the name of an app's second project, so an app by that name, or a name an `options` gave one,
    // can make two projects of one name, which Vitest refuses without saying whose they are.
    const seen = new Map()
    for (const project of all) {
        const named = project.test?.name ?? ''
        const owner = path.relative(workspace, project.test?.root ?? '')
        const first = seen.get(named)
        if (first !== undefined)
            throw new Error(
                `@sssb/tools/vitest: ${first} and ${owner} would both be the Vitest project "${named}" (an app's route tests are its name + "-routes"): rename one app, or give one a name in \`options\``,
            )
        seen.set(named, owner)
    }
    return all
}
