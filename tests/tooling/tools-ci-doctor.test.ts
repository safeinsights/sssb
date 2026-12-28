import path from 'node:path'
import { writeFileSync, mkdirSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { run } from '../../packages/tools/src/commands/ci.js'
import { makeTestTmpDir } from '../support/tmp-dir'

// What `sssb ci` hands doctor, with every check it runs stood in: the checks themselves are their own tests'.
const doctorRuns = vi.hoisted((): unknown[] => [])
vi.mock('../../packages/tools/src/commands/doctor.js', () => ({
    doctorFor: async (chosen: unknown) => {
        doctorRuns.push(chosen)
        return 0
    },
}))
vi.mock('../../packages/tools/src/commands/check-fences.js', () => ({ run: async () => 0 }))
vi.mock('../../packages/tools/src/commands/check-e2e.js', () => ({ run: async () => 0 }))

function write(file: string, value: unknown) {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}

describe('sssb ci lint-typecheck-unit', () => {
    it("gives doctor's `vitest list` 600 s, so a slow runner needs no setting (safeinsights/sssb#1303)", async () => {
        const root = makeTestTmpDir('sssb-ci-doctor-')
        write(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n    - apps/*\n')
        write(path.join(root, 'package.json'), {
            name: 'ws',
            private: true,
            scripts: { lint: 'node -e ""', typecheck: 'node -e ""' },
        })
        write(path.join(root, 'apps/alpha/package.json'), { name: 'alpha', dependencies: { '@sssb/kit': '0' } })
        const cwd = vi.spyOn(process, 'cwd').mockReturnValue(root)
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})
        try {
            await run(['lint-typecheck-unit', '--only', 'lint-typecheck', '--apps', 'apps/alpha'])
        } finally {
            cwd.mockRestore()
            log.mockRestore()
        }
        expect(doctorRuns).toHaveLength(1)
        expect(doctorRuns[0]).toMatchObject({ listSeconds: 600 })
    }, 60_000)
})
