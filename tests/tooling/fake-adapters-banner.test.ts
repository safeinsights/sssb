import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withSssb } from '../../packages/tools/src/next.js'

/**
 * The warning that a production build is serving fake adapters, once a build (safeinsights/sssb#1272): the Next preset
 * says it in `next build`'s main process and marks the environment, and the framework's registry stays quiet only in
 * that build's workers. The registry's half is held by packages/kit/src/adapters/production-guard.test.ts.
 */
const REPO = path.resolve(__dirname, '../..')
const APP = path.join(REPO, 'apps/starter')

/** The banner's lines, as a source file writes them: what both copies must agree on. */
const bannerLines = (file: string) =>
    [...readFileSync(path.join(REPO, file), 'utf8').matchAll(/`([^`]*)\\n`/g)]
        .map((match) => match[1]!.trim())
        .filter((line) => /FAKE ADAPTERS|Sign-in is passwordless|demo build or the e2e|APP_MODE=real\./.test(line))

/** Loads an app's Next config as `next <command>` would, and answers what the preset warned. */
function configFor(command: string, env: Record<string, string>): string[] {
    const argv = process.argv
    const warned: string[] = []
    vi.spyOn(console, 'warn').mockImplementation((message: string) => void warned.push(message))
    for (const name of ['APP_MODE', 'E2E_BUILD', 'DEMO_MODE', 'SSSB_FAKE_ADAPTERS_SAID']) vi.stubEnv(name, '')
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
    process.argv = ['node', '/app/node_modules/next/dist/bin/next', command]
    // Next runs in the app's directory, and next-intl resolves the request config from it.
    vi.spyOn(process, 'cwd').mockReturnValue(APP)
    try {
        withSssb({}, { appDir: APP })
    } finally {
        process.argv = argv
    }
    return warned.filter((message) => message.includes('FAKE ADAPTERS'))
}

afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
})

describe('the fake-adapters warning in a build', () => {
    it('is said by `next build`, which marks the environment its workers inherit', () => {
        const warned = configFor('build', { E2E_BUILD: '1' })
        expect(warned).toHaveLength(1)
        expect(warned[0]).toContain('FAKE ADAPTERS IN A PRODUCTION BUILD — bypass active: E2E_BUILD=1')
        expect(process.env['SSSB_FAKE_ADAPTERS_SAID']).toBe(String(process.pid))
    })

    // One inherited from an image, an env file or an outer build would otherwise silence the whole build.
    it('is said over a mark another process left in the environment', () => {
        const warned = configFor('build', { E2E_BUILD: '1', SSSB_FAKE_ADAPTERS_SAID: '1' })
        expect(warned).toHaveLength(1)
        expect(process.env['SSSB_FAKE_ADAPTERS_SAID']).toBe(String(process.pid))
    })

    it('is said once by a process that loads its config twice', () => {
        expect(configFor('build', { E2E_BUILD: '1', SSSB_FAKE_ADAPTERS_SAID: String(process.pid) })).toEqual([])
    })

    // Each of these leaves no mark, so the registry says it wherever it loads.
    it.each<[string, string, Record<string, string>]>([
        ['a server', 'start', { E2E_BUILD: '1' }],
        ['a real build', 'build', { E2E_BUILD: '1', APP_MODE: 'real' }],
        ['a build with no bypass, which the registry refuses', 'build', {}],
    ])('is left to the registry for %s', (_what, command, env) => {
        expect(configFor(command, env)).toEqual([])
        expect(process.env['SSSB_FAKE_ADAPTERS_SAID']).toBe('')
    })

    it('says the words the registry says', () => {
        const registry = bannerLines('packages/kit/src/adapters/index.ts')
        expect(registry).toHaveLength(4)
        expect(bannerLines('packages/tools/src/next.js')).toEqual(registry)
    })
})
