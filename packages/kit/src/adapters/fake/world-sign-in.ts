import { ForbiddenError } from '../../ports/errors'
import { listAllPeople } from './auth'
import { startSession } from './session'

/**
 * Signs a browser in as `personId` WITHOUT a second factor: THE SIMULATED WORLD'S OWN CONTROL, never a sign-in. Only
 * the Simulator's "become this person" (`../../server-lib/simulator-api.ts`) and a demo preset's viewpoint
 * (`../../server-lib/demo-presets.ts`, which the Simulator's `presets` route replays) call it, both reached through the
 * Simulator's catch-all behind the simulated-mode 404 and the cross-site guard: they
 * switch whose world the operator is looking at, as the operator could by reading the data directory, so there is
 * nothing for a second factor to protect there. INTERNAL: no `exports` entry, so an app's own route reaches it only by
 * replaying a demo preset (`applyDemoPreset`, `@sssb/kit/server-lib/demo-presets`), which signs in the preset's own
 * viewpoint and no one else; an app signs a person in with `devSignIn` (./auth.ts), which asks for the second factor a
 * person has set up.
 */
export async function signInAsWorldControl(personId: string): Promise<void> {
    const person = listAllPeople().find((candidate) => candidate.id === personId)
    if (!person) throw new ForbiddenError(`unknown person: ${personId}`)
    await startSession(person)
}
