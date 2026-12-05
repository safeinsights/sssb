import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { appNames } from '../support/app-scaffold'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))

/**
 * Each app hands SSSB the theme its deployment params declare: `getTenantTheme` reads the identity seam's
 * `themeTokens`, while `SssbApp` checks `params.ui.theme`, and the two must be one value.
 */
describe.each(appNames(REPO_ROOT))('the %s app', (name) => {
    const load = (file: string) => import(pathToFileURL(path.join(REPO_ROOT, 'apps', name, file)).href)

    it("exports params.ui.theme as the identity seam's themeTokens", async () => {
        const { params } = await load('config/params.ts')
        const identity = await load('src/app-config/identity.ts')
        expect(params.ui.theme).toBeDefined()
        expect(identity.themeTokens).toBe(params.ui.theme)
    })
})
