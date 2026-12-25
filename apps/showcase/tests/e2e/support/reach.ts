import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = path.resolve(__dirname, '../../../../..')

/**
 * On CI, what makes a server of the suite write down each request it answers, for CI's `e2e-reach` job to say which
 * pages and handlers no spec reached (`scripts/e2e-reach.mjs`, safeinsights/sssb#1208). The workflow uploads the
 * directory. Nothing off CI: `pnpm e2e:reach` sets its own.
 */
export function reachEnv(): Record<string, string> {
    if (!process.env.CI || process.env.E2E_REACH_DIR) return {}
    const recorder = pathToFileURL(path.join(ROOT, 'scripts/e2e-reach/record.mjs')).href
    return {
        E2E_REACH_DIR: path.join(ROOT, 'e2e-reach'),
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${recorder}`.trim(),
    }
}
