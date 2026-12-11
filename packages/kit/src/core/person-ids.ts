/**
 * The ids among `ids` that can be a person's, once each, in their first order: never an empty one, nor one holding a
 * `:` (an erased person's pseudonym, a machine, a `system:` writer). What every reader of people's names asks about
 * (the people directory, `loadPeopleNames`, the audit list's people source). Internal: no subpath publishes it.
 */
export function personIds(ids: readonly string[]): string[] {
    return [...new Set(ids.filter((id) => id !== '' && !id.includes(':')))]
}
