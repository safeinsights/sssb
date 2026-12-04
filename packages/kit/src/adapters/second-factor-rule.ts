import * as abilitiesSeam from '@sssb/app-config/abilities'
import { cache } from 'react'
import type { SecondFactorPerson, SecondFactorRule } from '../ports/auth'
import type { DbPort } from '../ports/db'

/**
 * The app's `secondFactorRequiredFor` (`SecondFactorRule`, `@sssb/kit/ports/auth`), when its abilities seam exports one.
 * Looked up rather than imported by name because it is optional, as `jobRetry` is (../core/jobs.ts): an app without it
 * still builds. Only a function counts.
 */
export function appSecondFactorRule(): SecondFactorRule | undefined {
    const rule = (abilitiesSeam as Record<string, unknown>)['secondFactorRequiredFor']
    return typeof rule === 'function' ? (rule as SecondFactorRule) : undefined
}

/**
 * The answers of the request being rendered, by person and placement: every signed-in page reads the person several
 * times (the root layout, a protected layout, the page), and each read asks the rule. React's `cache` gives each server
 * render its own map; outside a render every call gets a new one, so nothing outlives a request. A failed answer is
 * forgotten.
 */
const renderAnswers = cache((): Map<string, Promise<boolean>> => new Map())

/**
 * Whether the app's rule requires a second factor of `person`, over `db`, or undefined when the app has no rule: what
 * the configured auth port is handed (./configured-auth.ts). Anything but `false` from the rule requires one.
 */
export function secondFactorRuleOver(db: DbPort): ((person: SecondFactorPerson) => Promise<boolean>) | undefined {
    const rule = appSecondFactorRule()
    if (!rule) return undefined
    return (person) => {
        const answers = renderAnswers()
        const key = JSON.stringify([person.userId, person.tenantSlug, person.orgSlug, person.role])
        const pending = answers.get(key)
        if (pending) return pending
        const asked = Promise.resolve(rule(person, { db })).then((answer) => answer !== false)
        answers.set(key, asked)
        asked.catch(() => {
            if (answers.get(key) === asked) answers.delete(key)
        })
        return asked
    }
}
