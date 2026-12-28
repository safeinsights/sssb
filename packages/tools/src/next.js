// @ts-check
// THE NEXT PRESET (ADR-0014 parts 2 and 6).
//
//     // apps/<app>/next.config.ts
//     import { withSssb } from '@sssb/tools/next'
//     export default withSssb({ typedRoutes: true }, { appDir: __dirname })
//
// What every SSSB app's Next config needs, with the app's own settings layered over it:
// - `transpilePackages: ['@sssb/kit']`: the framework ships TypeScript source, compiled by the app's build.
// - next-intl's plugin, pointed at the framework's request config. next-intl's default lookup only knows
//   ./src/i18n/request.ts, and SSSB's lives in the framework (ADR-0012). The path is the published subpath
//   `@sssb/kit/i18n/request`, resolved from the app's directory through the shared resolver (rule 4), never a path
//   into the package's internal layout, and handed to the plugin relative to the app, as next-intl and Turbopack
//   read it. The plugin itself is the app's own next-intl, loaded from the app's directory.
// - `output: 'standalone'`: the deployed artifact is the standalone server in a Lambda (ADR-0001).
// - the native and WASM server dependencies kept external, so their runtime file loading keeps working.
// - `agentRules: false` and `experimental.agentUpgrade: false`, so `next dev` stays hermetic: without the first it
//   writes an AGENTS.md into the app whenever it detects an AI coding agent; without the second every `next dev`
//   outside CI queries npm's advisory feed for the installed next, and an agent's run stops when an advisory matches.
//   Both are defined in node_modules/next/dist/docs/01-app/03-api-reference/05-config/01-next-config-js/.
//
// Pass the app's directory: Next loads the config with the app as the working directory, which is the default, but
// another tool that loads it (knip does) may not.
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { resolveAppsKit, resolveFromApp } from './kit.js'

/** @param {string[] | undefined} list @param {string[]} add */
const union = (list, add) => [...new Set([...(list ?? []), ...add])]

/**
 * Says, once, that a `next build` is serving fake adapters (`DEMO_MODE=1` or `E2E_BUILD=1`), and marks the environment
 * with this process's id, so the framework's registry stays quiet in the build's workers, its children, which would each
 * say it again (safeinsights/sssb#1272). The words are the registry's (`@sssb/kit`'s adapters/index.ts), which says them
 * everywhere else, in every server too. A test holds the two copies to each other.
 */
function sayFakeAdaptersOnce() {
    const building = process.argv[2] === 'build' && /[\\/]next(\.js)?$/.test(process.argv[1] ?? '')
    // Only this process's own mark says it has spoken: another's, inherited or set by hand, is overwritten.
    const mine = String(process.pid)
    if (!building || process.env.SSSB_FAKE_ADAPTERS_SAID === mine || process.env.APP_MODE === 'real') return
    const bypass = process.env.DEMO_MODE === '1' ? 'DEMO_MODE=1' : process.env.E2E_BUILD === '1' ? 'E2E_BUILD=1' : null
    if (bypass === null) return
    console.warn(
        `\n${'!'.repeat(80)}\n` +
            `FAKE ADAPTERS IN A PRODUCTION BUILD — bypass active: ${bypass}\n` +
            `Sign-in is passwordless person switching; there is no real authentication.\n` +
            `This is correct for a demo build or the e2e suite. If this is a real deployment,\n` +
            `stop it now and set APP_MODE=real.\n` +
            `${'!'.repeat(80)}\n`,
    )
    process.env.SSSB_FAKE_ADAPTERS_SAID = mine
}

/** @type {import('./next.d.ts').withSssb} */
export function withSssb(nextConfig = {}, { appDir = process.cwd() } = {}) {
    sayFakeAdaptersOnce()
    // Real paths on both ends: the request config comes back as a real path (the shared check returns one), so the
    // app's directory must be one too, or a checkout behind a symlink (macOS's /tmp, a symlinked home or worktree)
    // gets a relative path that climbs out of one spelling and back in through the other, and a module graph that
    // resolves under two spellings loads two copies of next's modules.
    const root = realpathSync(path.resolve(appDir))
    const request = resolveAppsKit(root, 'i18n/request')
    const relative = path.relative(root, request).split(path.sep).join('/')
    const pluginFile = resolveFromApp(root, 'next-intl/plugin', "the framework's i18n needs")
    const plugin = createRequire(pluginFile)(pluginFile)
    /** @type {(path: string) => (config: import('next').NextConfig) => import('next').NextConfig} */
    const createNextIntlPlugin = plugin.default ?? plugin
    const withNextIntl = createNextIntlPlugin(relative.startsWith('.') ? relative : `./${relative}`)

    return withNextIntl({
        output: 'standalone',
        agentRules: false,
        ...nextConfig,
        transpilePackages: union(nextConfig.transpilePackages, ['@sssb/kit']),
        serverExternalPackages: union(nextConfig.serverExternalPackages, ['@electric-sql/pglite', 'pg']),
        experimental: { agentUpgrade: false, ...nextConfig.experimental },
    })
}
