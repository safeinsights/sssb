import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { writeFileAtomicSync } from './atomic-write'
import { dataDir } from './data-dir'

/**
 * The simulated world's erasure-log key (../real/erasure-log-key.ts is the deployment's): a per-checkout 32-byte hex
 * key at `.data/auth/erasure-log-key`, 0600, made on first use. Snapshots keep it as they keep the dev secret
 * (./simulator-admin.ts): restoring a snapshot saved before the key existed must not change it, or the log the restore
 * kept could no longer be matched.
 */
export const ERASURE_LOG_KEY_FILE = 'erasure-log-key'

export function devErasureLogKey(): Promise<string> {
    const file = path.join(dataDir('auth'), ERASURE_LOG_KEY_FILE)
    if (!existsSync(file)) writeFileAtomicSync(file, randomBytes(32).toString('hex'), { mode: 0o600 })
    return Promise.resolve(readFileSync(file, 'utf8'))
}
