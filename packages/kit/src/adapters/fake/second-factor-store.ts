import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { secondFactorState, type SecondFactorState } from '../../core/second-factor'
import { dataDir } from './data-dir'

/**
 * The fake identity provider's second factors: what a simulated world's people have set up, kept in
 * `<data dir>/auth/second-factor.json` beside the invitations and the dynamic people (./auth.ts), as the same
 * read-a-JSON-file-or-default-empty pattern. Simulated-mode only, NOT part of `AuthPort`: the port says what a person
 * has through `AuthUser.secondFactor`, and this is where the fake's answer comes from. Only the READ side is here;
 * what writes it (setting up, removing, replacing codes, using one) arrives with the Simulator's routes.
 *
 * Keyed by person id. `secret` is the confirmed authenticator's base32 secret, so its presence IS the authenticator
 * (`pendingSecret` is one not yet confirmed, and counts for nothing); `lastStep` is the latest time step a code was
 * accepted at, so a code is good once (`@sssb/kit/core/totp`); `backupCodeHashes` are hashes of the unused backup
 * codes, never the codes. Hashes alone never make a factor: backup codes count only behind one.
 */
interface StoredSecondFactor {
    secret?: string
    pendingSecret?: string
    lastStep?: number
    backupCodeHashes?: string[]
}

function secondFactorFile(): string {
    return path.join(dataDir('auth'), 'second-factor.json')
}

/** Every person's stored factors, or none when nothing was ever set up. */
export function readSecondFactorStore(): Record<string, StoredSecondFactor> {
    const file = secondFactorFile()
    if (!existsSync(file)) return {}
    const stored: unknown = JSON.parse(readFileSync(file, 'utf8'))
    // Not read as "nobody has a factor": a file that is not a map is a broken world, and says so.
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored))
        throw new Error(`${file} must hold an object keyed by person id`)
    return stored as Record<string, StoredSecondFactor>
}

/**
 * What `personId` has set up, as `AuthUser.secondFactor` says it. Fail-closed on what the file holds: only a non-empty
 * string `secret` is an authenticator, and only a non-empty list of hashes is backup codes. A person the store does
 * not name, and an id that is an Object.prototype name, have nothing. A file that is not a map of people throws (see
 * `readSecondFactorStore`), never reads as nobody having a factor.
 */
export function secondFactorStateFor(personId: string): SecondFactorState {
    const store = readSecondFactorStore()
    const entry = Object.hasOwn(store, personId) ? store[personId] : undefined
    return secondFactorState({
        authenticator: typeof entry?.secret === 'string' && entry.secret !== '',
        // Phone is a later slice's: the fake has no way to set one up yet.
        phone: false,
        backupCodes: Array.isArray(entry?.backupCodeHashes) && entry.backupCodeHashes.length > 0,
    })
}
