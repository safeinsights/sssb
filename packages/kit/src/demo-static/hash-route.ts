import { useEffect, useState } from 'react'

/**
 * The static demo's router (ADR-0006). App Router client navigation cannot run from `file://`, so the
 * demo shell is ONE entry point that reads the location hash and picks a screen — which is why every
 * screen in this codebase is router-agnostic in the first place. Deliberately not a router library:
 * the whole contract is "a string, and a way to change it", plus `matchHashRoute` to read one.
 */

/** The current route: the hash with its leading `#/` stripped (so the welcome route is `''`). */
export function useHashRoute(): string {
    const [route, setRoute] = useState(() => window.location.hash.replace(/^#\/?/, ''))
    useEffect(() => {
        const onChange = () => setRoute(window.location.hash.replace(/^#\/?/, ''))
        window.addEventListener('hashchange', onChange)
        return () => window.removeEventListener('hashchange', onChange)
    }, [])
    return route
}

/** Navigate. Setting the hash fires `hashchange`, which every mounted useHashRoute picks up. */
export function go(route: string) {
    window.location.hash = `#/${route}`
}

type SegmentParam<S extends string> = S extends `:${infer Name}` ? Name : never
type PatternParams<P extends string> = P extends `${infer Head}/${infer Rest}`
    ? SegmentParam<Head> | PatternParams<Rest>
    : SegmentParam<P>

/** The params a pattern names: `'tickets/:id'` gives `{ id: string }`. */
export type HashRouteParams<P extends string> = { [Name in PatternParams<P>]: string }

/** A route a pattern matched: its params, decoded, and its query (what follows `?`). */
export interface HashRouteMatch<P extends string> {
    params: HashRouteParams<P>
    search: URLSearchParams
}

/**
 * Reads a route against a pattern of `/`-separated segments, where `:name` matches any one non-empty segment:
 * `matchHashRoute('tickets/:id', 'tickets/T-7?tab=notes')` gives `{ params: { id: 'T-7' }, search }` with `tab` in
 * `search`. Every segment must match and the counts must agree, so `'tickets/:id'` matches neither `tickets` nor
 * `tickets/7/notes`. A param that is not valid percent-encoding matches nothing.
 */
export function matchHashRoute<P extends string>(pattern: P, route: string): HashRouteMatch<P> | null {
    const queryAt = route.indexOf('?')
    const path = queryAt === -1 ? route : route.slice(0, queryAt)
    const search = new URLSearchParams(queryAt === -1 ? '' : route.slice(queryAt + 1))
    const wanted = pattern.split('/')
    const given = path.split('/')
    if (wanted.length !== given.length) return null
    const params: Record<string, string> = {}
    for (const [index, segment] of wanted.entries()) {
        const actual = given[index] ?? ''
        if (segment.startsWith(':')) {
            if (actual === '') return null
            try {
                params[segment.slice(1)] = decodeURIComponent(actual)
            } catch {
                return null
            }
        } else if (segment !== actual) {
            return null
        }
    }
    return { params: params as HashRouteParams<P>, search }
}
