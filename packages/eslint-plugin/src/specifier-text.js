// TEXT HELPERS THE RULES RUN ON WHAT A LINTED FILE CONTROLS (its specifiers, its file name), written so their time is
// linear in the text. A regex that leaves a `.*` to match up to `$` from every start position (`/[?#].*$/`, which is
// retried from each `?` or `#` when a newline follows) or an unanchored `(.*[\\/])?` takes time quadratic in a long
// input, and a linted file is free to hold one (CodeQL's js/polynomial-redos).

/**
 * `text` cut at its first `?` or `#`: a bundler's resource query or hash (`./raw.ts?raw`, `pg#x`). The index is found by
 * one scan, so the cut takes time linear in `text`.
 * @param {string} text
 * @returns {string}
 */
export function cutQueryOrHash(text) {
    const cut = text.search(/[?#]/)
    return cut < 0 ? text : text.slice(0, cut)
}

const ROUTE_NAME = /^route\.[cm]?[jt]sx?$/
/**
 * Whether `filename` is a route handler's file in an app: a `route.*` (`.ts`, `.tsx`, `.js`, `.jsx`, and their `.m`/`.c`
 * forms) at or below a `src/app/` directory, at any depth. The path is split into its segments once, and each pair of
 * segments is looked at once, so the test takes time linear in the path.
 * @param {string} filename
 * @returns {boolean}
 */
export function isRouteFile(filename) {
    const segments = filename.split(/[\\/]/)
    if (!ROUTE_NAME.test(segments.at(-1) ?? '')) return false
    for (let i = 0; i + 2 < segments.length; i++) {
        if (segments[i] === 'src' && segments[i + 1] === 'app') return true
    }
    return false
}
