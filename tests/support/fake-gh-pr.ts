import { chmodSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { makeTestTmpDir } from './tmp-dir'

/**
 * A `gh` for .github/scripts/int-pr.sh, which asks for one thing: the base a pull request has NOW. It answers only that
 * call, for pull request 7 of `o/r`, and fails on any other, so a script that asked for something else reads nothing.
 * `current` is the base it answers; `null` is an API that fails as `gh api` does, printing the error body to stdout.
 */
export function fakeGhPr(current: string | null): Record<string, string> {
    const bin = makeTestTmpDir('sssb-fake-gh-')
    const gh = path.join(bin, 'gh')
    writeFileSync(
        gh,
        `#!/bin/sh
[ "$*" = "api repos/o/r/pulls/7 --jq .base.ref" ] || { echo "unexpected call: $*" >&2; exit 1; }
[ -z "\${FAKE_GH_FAILS:-}" ] || { echo '{"message":"Server Error"}'; exit 1; }
printf '%s\\n' "$FAKE_GH_BASE"
`,
    )
    chmodSync(gh, 0o755)
    return {
        PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}`,
        PR_NUMBER: '7',
        REPO: 'o/r',
        GH_TOKEN: 'unused',
        FAKE_GH_BASE: current ?? '',
        FAKE_GH_FAILS: current === null ? '1' : '',
    }
}
