import { hasSecondFactor, passedSecondFactor } from '../core/second-factor'
import type { AuthUser } from '../ports/auth'
import { SecondFactorStepUpError } from '../ports/errors'

/** The most a step-up may allow, in minutes: a day. Anything older is no step-up. */
const MAX_STEP_UP_MINUTES = 24 * 60

/**
 * A step-up (safeinsights/sssb#421): throws `SecondFactorStepUpError` (`@sssb/kit/ports/errors`) unless `user`'s session
 * passed a second factor, of a person who has one set up, at most `maxAgeMinutes` ago. Call it in a route on its own
 * path, after `authorize(...)` and before a sensitive action: minting a token, approving a command-line sign-in,
 * granting anything that outlives the session. The person then proves one on SSSB's own screen
 * (`useSecondFactorStepUp`, `SecondFactorClient.verify`) and the call is tried again. A person with no factor set up gets
 * the error with `enrol`: there is nothing to prove one with until they set one up.
 *
 * It reads only the session (`AuthUser.sessionSecondFactor`, Clerk's `fva`), never what the person has set up alone, so
 * a fresh password is never a fresh second factor.
 *
 * @throws Error (a programming error, a 500, never a 403) when `maxAgeMinutes` is not a whole number from 0 to 1440.
 */
export function requireRecentSecondFactor(user: AuthUser, { maxAgeMinutes }: { maxAgeMinutes: number }): void {
    if (!Number.isInteger(maxAgeMinutes) || maxAgeMinutes < 0 || maxAgeMinutes > MAX_STEP_UP_MINUTES) {
        throw new Error(
            `requireRecentSecondFactor: maxAgeMinutes must be a whole number from 0 to ${MAX_STEP_UP_MINUTES}, got ${String(maxAgeMinutes)}`,
        )
    }
    const enrolled = hasSecondFactor(user)
    if (!enrolled || !passedSecondFactor(user, maxAgeMinutes))
        throw new SecondFactorStepUpError(maxAgeMinutes, !enrolled)
}
