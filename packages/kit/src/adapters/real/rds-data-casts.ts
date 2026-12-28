import { IDENT_CHAR, sqlSegments } from './rds-data-codec'

/**
 * The parameter types a statement states itself (safeinsights/sssb#1230). Where every place a parameter is used casts it to the
 * same type, `$1::uuid` or `cast($1 as uuid)`, Postgres infers that type for it and nothing needs to be asked. The
 * RDS Data API dialect (./rds-data-dialect.ts) then sends the statement at once.
 *
 * DENY BY DEFAULT. A wrong answer here converts a value silently, and a missed one costs a call, so only the built-in
 * types below count, spelled as one bare word, with a length or `[]` after it. Everything else is asked: a quoted or
 * schema-qualified name, a domain or an enum of the app's, a type of several words (`double precision`), a
 * parenthesized parameter.
 */

/**
 * What Postgres calls each type (`format_type(oid, -1)`), by the names it may be written with. An unquoted name finds
 * the built-in type first: `pg_catalog` leads every search path that does not place it later on purpose.
 */
const BUILT_IN: ReadonlyMap<string, string> = new Map([
    ['bigint', 'bigint'],
    ['bool', 'boolean'],
    ['boolean', 'boolean'],
    ['bytea', 'bytea'],
    ['date', 'date'],
    ['decimal', 'numeric'],
    ['float4', 'real'],
    ['float8', 'double precision'],
    ['int', 'integer'],
    ['int2', 'smallint'],
    ['int4', 'integer'],
    ['int8', 'bigint'],
    ['integer', 'integer'],
    ['json', 'json'],
    ['jsonb', 'jsonb'],
    ['numeric', 'numeric'],
    ['real', 'real'],
    ['smallint', 'smallint'],
    ['text', 'text'],
    ['timestamptz', 'timestamp with time zone'],
    ['uuid', 'uuid'],
    ['varchar', 'character varying'],
])

/** Every name a cast is read by. */
export const BUILT_IN_CASTS: readonly string[] = [...BUILT_IN.keys()]

const SPACE = /\s/

/**
 * The type of each of the statement's `count` parameters, or null when it does not state them all: a parameter used
 * anywhere without a cast, or cast to two types, or one this does not know.
 */
export function statedTypes(sql: string, count: number): readonly string[] | null {
    const code = codeOf(sql)
    const types: (string | undefined)[] = new Array<string | undefined>(count).fill(undefined)
    for (let at = code.indexOf('$'); at !== -1; at = code.indexOf('$', at + 1)) {
        // A `$` inside an identifier is part of it.
        if (at > 0 && IDENT_CHAR.test(code[at - 1]!)) continue
        let end = at + 1
        while (end < code.length && code[end]! >= '0' && code[end]! <= '9') end += 1
        if (end === at + 1) continue
        const index = Number(code.slice(at + 1, end)) - 1
        const type = castAfter(code, end) ?? castAround(code, at, end)
        if (type === null || index < 0 || index >= count) return null
        if ((types[index] ??= type) !== type) return null
    }
    return types.every((type) => type !== undefined) ? (types as string[]) : null
}

/** The statement with each comment a space, and each literal and quoted identifier one `"`, so no cast is read in one. */
function codeOf(sql: string): string {
    return sqlSegments(sql)
        .map(({ text, code }) => (code ? text : text.startsWith('--') || text.startsWith('/*') ? ' ' : '"'))
        .join('')
}

function skipSpace(code: string, i: number): number {
    while (i < code.length && SPACE.test(code[i]!)) i += 1
    return i
}

/** `$n :: type` */
function castAfter(code: string, end: number): string | null {
    const i = skipSpace(code, end)
    return code.startsWith('::', i) ? (typeAt(code, i + 2)?.type ?? null) : null
}

/** `cast ( $n as type )` */
function castAround(code: string, start: number, end: number): string | null {
    let i = start - 1
    while (i >= 0 && SPACE.test(code[i]!)) i -= 1
    if (code[i] !== '(') return null
    i -= 1
    while (i >= 0 && SPACE.test(code[i]!)) i -= 1
    if (code.slice(Math.max(0, i - 3), i + 1).toLowerCase() !== 'cast') return null
    const before = code[i - 4]
    if (before !== undefined && (IDENT_CHAR.test(before) || before === '.' || before === '"')) return null
    const as = wordAt(code, end)
    if (as?.word !== 'as') return null
    const named = typeAt(code, as.end)
    return named && code[skipSpace(code, named.end)] === ')' ? named.type : null
}

/** The bare word at `i`, past any space, lower-cased as Postgres folds it. */
function wordAt(code: string, i: number): { word: string; end: number } | null {
    const start = skipSpace(code, i)
    let end = start
    while (end < code.length && IDENT_CHAR.test(code[end]!)) end += 1
    return end === start ? null : { word: code.slice(start, end).toLowerCase(), end }
}

/** The type named at `i`: what Postgres infers for a parameter cast to it (a length is the cast's, not the parameter's). */
function typeAt(code: string, i: number): { type: string; end: number } | null {
    const name = wordAt(code, i)
    const type = name && BUILT_IN.get(name.word)
    if (!type) return null
    let { end } = name
    const length = /\s*\(\s*\d+\s*(?:,\s*\d+\s*)?\)/y
    length.lastIndex = end
    if (length.test(code)) end = length.lastIndex
    // A length it cannot read, `numeric(3, -2)`: what follows it may still be `[]`.
    if (code[skipSpace(code, end)] === '(') return null
    let array = false
    for (;;) {
        const open = skipSpace(code, end)
        if (code[open] !== '[') break
        let close = open + 1
        while (close < code.length && /[\s\d]/.test(code[close]!)) close += 1
        // `[1:2]`, or a subscript that is no array bound: not a type's.
        if (code[close] !== ']') return null
        array = true
        end = close + 1
    }
    // `text.kind` names a type `kind` of a schema `text`; `int array` is an array type.
    if (code[skipSpace(code, end)] === '.' || wordAt(code, end)?.word === 'array') return null
    return { type: array ? `${type}[]` : type, end }
}
