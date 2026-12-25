// @ts-check
/** Which pages and route handlers a run's requests reached, with nothing that touches a disk (safeinsights/sssb#1208). */

const VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

/** @typedef {{ id: string, segments: string[] }} Target `id` is a file under the app's `src/app`, with a verb for a handler */

/**
 * The verbs a `route.ts` exports: declared, or re-exported under the verb's name.
 * @param {string} source
 */
export function verbsOf(source) {
    // What this does not read must not pass for nothing to reach, beside a verb it does read.
    if (/^export\s*(?:\*|(?:const|let|var)\s*[{[])/m.test(source)) {
        throw new Error('a route exports by `export *` or by destructuring, which verbsOf does not read')
    }
    const declared = [...source.matchAll(/^export\s+(?:async\s+)?(?:function|const)\s+([A-Z]+)\b/gm)].map((m) => m[1])
    const listed = [...source.matchAll(/^export\s*\{([^}]*)\}/gm)].flatMap((m) =>
        /** @type {string} */ (m[1]).split(',').map((name) =>
            name
                .trim()
                .split(/\s+as\s+/)
                .at(-1),
        ),
    )
    return VERBS.filter((verb) => declared.includes(verb) || listed.includes(verb))
}

/** A file's URL segments: a route group and a slot are no part of the address. @param {string} file */
const segmentsOf = (file) =>
    file
        .split('/')
        .slice(0, -1)
        .filter((part) => !/^[(@]/.test(part))

/**
 * What there is to reach: each page, and each verb of each route file.
 * @param {{ file: string, source: string }[]} files paths under the app's `src/app`
 * @returns {Target[]}
 */
export function targetsOf(files) {
    return files.flatMap(({ file, source }) => {
        const segments = segmentsOf(file)
        if (/(^|\/)page\.tsx?$/.test(file)) return [{ id: file, segments }]
        const verbs = verbsOf(source)
        if (verbs.length === 0) throw new Error(`${file}: no exported verb found, so nothing would say it is unreached`)
        return verbs.map((verb) => ({ id: `${verb} ${file}`, segments }))
    })
}

/** How a pattern matches an address: null, or a key that sorts the most specific first. @param {string[]} pattern @param {string[]} parts */
function match(pattern, parts) {
    let key = ''
    for (const [i, segment] of pattern.entries()) {
        if (/^\[\[?\.\.\./.test(segment)) return parts.length > i || segment.startsWith('[[') ? `${key}2` : null
        if (parts[i] === undefined) return null
        const dynamic = segment.startsWith('[')
        // No page or handler of the app's is a file name: `/robots.txt` is not the home page of a locale so named.
        if (dynamic && i === 0 && parts[i].includes('.')) return null
        if (!dynamic && segment !== parts[i]) return null
        key += dynamic ? '1' : '0'
    }
    return pattern.length === parts.length ? key : null
}

/**
 * The targets the recorded requests reached. A page is reached when it was served (a redirect away from it is not), a
 * handler when it answered with a success, or a 303, which only a handler sends (a download's). A 307 or 308 is as likely
 * the proxy's or Next's own, sent before the handler ran.
 * @param {Target[]} targets
 * @param {string[]} lines `METHOD status path`, as ./record.mjs writes them
 * @returns {Set<string>}
 */
export function reachedBy(targets, lines) {
    const reached = new Set()
    for (const line of new Set(lines)) {
        const [method = '', status = '', ...rest] = line.split(' ')
        const parts = rest.join(' ').split('/').filter(Boolean)
        const code = Number(status)
        const best = targets
            .filter(({ id }) => !id.includes(' ') || id.startsWith(`${method} `))
            .map((target) => ({ target, key: match(target.segments, parts) }))
            .filter((found) => found.key !== null)
            .sort((a, b) => (/** @type {string} */ (a.key) < /** @type {string} */ (b.key) ? -1 : 1))[0]?.target
        if (!best) continue
        const handler = best.id.includes(' ')
        if (handler ? (code >= 200 && code < 300) || code === 303 : method === 'GET' && code === 200)
            reached.add(best.id)
    }
    return reached
}

/**
 * What a run left unreached that nothing names, and what is named that was reached after all or no longer exists.
 * @param {Target[]} targets
 * @param {Set<string>} reached
 * @param {Record<string, string>} named target id to the reason no spec reaches it
 */
export function judge(targets, reached, named) {
    const ids = targets.map((target) => target.id)
    return {
        unreached: ids.filter((id) => !reached.has(id) && !Object.hasOwn(named, id)),
        stale: Object.keys(named).filter((id) => reached.has(id) || !ids.includes(id)),
    }
}
