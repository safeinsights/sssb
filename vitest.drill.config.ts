import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import type { ViteUserConfig } from 'vitest/config'
import { takeOut } from './scripts/drills/engine.mjs'
import { DRILLS } from './scripts/drills/list.mjs'
import contract from './vitest.contract.config'
import unit from './vitest.config'

/**
 * One drill (scripts/drill.mjs): the unit or the contract configuration as it is, with one source file served without
 * its safeguard. The file on disk is never written, so drills run side by side and an interrupted one leaves nothing.
 */
const root = fileURLToPath(new URL('.', import.meta.url))
const drill = DRILLS.find((entry) => entry.id === process.env['DRILL_ID'])
const loadedFile = process.env['DRILL_LOADED_FILE']
if (!drill || !loadedFile) throw new Error('vitest.drill.config.ts is scripts/drill.mjs’s to run: use `pnpm drill`')

const target = path.join(root, drill.file)
const withoutSafeguard: Plugin = {
    name: 'sssb-drill',
    enforce: 'pre',
    load(id) {
        if (id.split('?')[0] !== target) return null
        writeFileSync(loadedFile, drill.id)
        return takeOut(drill, readFileSync(target, 'utf8'))
    },
}

export default async (): Promise<ViteUserConfig> => {
    const base = (
        drill.suite === 'contract' ? contract : await (unit as () => Promise<ViteUserConfig>)()
    ) as ViteUserConfig
    return {
        ...base,
        test: {
            ...base.test,
            projects: base.test?.projects?.map((project) =>
                typeof project === 'object' && 'test' in project
                    ? { ...project, plugins: [withoutSafeguard, ...(project.plugins ?? [])] }
                    : project,
            ),
        },
    }
}
