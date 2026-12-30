// @vitest-environment node
// safeinsights/sssb#1280: two pack and consume runs on one machine shared a directory, and the second wiped the first's
// workspace while its gates ran.
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultDirectory, holdDirectory } from '../../scripts/pack-and-consume/directory.mjs'
import { makeTestTmpDir } from '../support/tmp-dir'

const children: ReturnType<typeof spawn>[] = []
afterEach(() => {
    for (const child of children.splice(0)) child.kill('SIGKILL')
})

/** A process that lives until it is killed, standing for another run. */
function otherRun() {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    children.push(child)
    return child
}

const gone = (child: ReturnType<typeof spawn>) =>
    new Promise<void>((resolve) => {
        child.once('exit', () => resolve())
        child.kill('SIGKILL')
    })

const holders = (dir: string) => readdirSync(dir).filter((name) => name.startsWith('.sssb-pack-and-consume.run-'))

describe('the directory a pack and consume run works in by default', () => {
    it('is one per checkout, the same on every run', () => {
        const one = defaultDirectory('/repos/sssb', '/tmp')
        expect(one).toBe(defaultDirectory('/repos/sssb', '/tmp'))
        expect(one).not.toBe(defaultDirectory('/repos/sssb/.claude/worktrees/two', '/tmp'))
        expect(one).not.toBe(defaultDirectory('/elsewhere/sssb', '/tmp'))
        expect(path.dirname(one)).toBe(path.normalize('/tmp'))
    })

    it('is what the script uses with no --dir, and holds before it wipes anything', () => {
        const script = readFileSync(path.join(__dirname, '../../scripts/pack-and-consume.mjs'), 'utf8')
        expect(script).toContain('path.resolve(dirArg ?? defaultDirectory(REPO))')
        const held = script.indexOf('holdDirectory(BASE, REPO)')
        expect(held).toBeGreaterThan(0)
        expect(held).toBeLessThan(script.indexOf('rmSync(target'))
    })
})

describe('holding it', () => {
    it('refuses a directory another live run holds, naming it, and leaves nothing behind', () => {
        const dir = makeTestTmpDir('pack-hold-')
        const first = otherRun()
        holdDirectory(dir, '/repos/first', first.pid)
        expect(() => holdDirectory(dir, '/repos/second')).toThrow(
            new RegExp(`in use by another pack and consume run \\(pid ${first.pid}, from /repos/first\\)`),
        )
        expect(holders(dir)).toEqual([`.sssb-pack-and-consume.run-${first.pid}`])
    })

    it('offers --dir only against another checkout, since one checkout packs from one tree', () => {
        const dir = makeTestTmpDir('pack-hold-')
        const first = otherRun()
        holdDirectory(dir, '/repos/first', first.pid)
        expect(() => holdDirectory(dir, '/repos/second')).toThrow(
            /wait for that run, or give this one its own with --dir/,
        )
        expect(() => holdDirectory(dir, '/repos/first')).toThrow(/so wait for that run\. If pid/)
    })

    it('takes over from a run that was killed, and gives the directory back', async () => {
        const dir = makeTestTmpDir('pack-hold-')
        const first = otherRun()
        holdDirectory(dir, '/repos/first', first.pid)
        await gone(first)
        const release = holdDirectory(dir, '/repos/second')
        expect(holders(dir)).toEqual([`.sssb-pack-and-consume.run-${process.pid}`])
        release()
        expect(holders(dir)).toEqual([])
    })

    it('touches nothing else in the directory', () => {
        const dir = makeTestTmpDir('pack-hold-')
        const kept = path.join(dir, '.sssb-pack-and-consume')
        writeFileSync(kept, '')
        holdDirectory(dir, '/repos/first')()
        expect(existsSync(kept)).toBe(true)
    })
})
