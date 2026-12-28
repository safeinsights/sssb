import type { ArrayValue, ColumnMetadata, Field, SqlParameter } from '@aws-sdk/client-rds-data'

/**
 * The pure half of the RDS Data API dialect (./rds-data-dialect.ts): SQL rewriting, value encoding,
 * result decoding and error normalization. No I/O, so every rule here is unit-tested directly
 * (./rds-data-codec.test.ts) and the contract suite proves the composition against real Postgres.
 *
 * The one idea everything here serves: SSSB's SQL is written for node-postgres, which sends each
 * parameter as text with NO type and lets Postgres infer it from context (`id = $1` makes `$1` a uuid).
 * The Data API cannot do that — an untyped string arrives as `varchar`, and `uuid = varchar` is an error
 * on real Aurora. So the dialect asks Postgres what it would have inferred (PREPARE, then
 * `pg_prepared_statements.parameter_types`), and sends every value as a string wrapped in an explicit
 * `CAST(:name AS <that type>)`. That reproduces node-postgres's semantics instead of approximating them
 * with per-value guesses, and it is also what lets an array reach the server at all: the Data API
 * rejects array parameters, but an array literal cast to `uuid[]` is a string.
 *
 * The type in that CAST never carries a length, and a domain is replaced by the type it is built on.
 * An explicit cast to `char(3)`, `bit(4)` or a domain over `varchar(3)` truncates or pads a value that
 * does not fit, where node-postgres's untyped parameter is checked against the column on assignment and
 * refused. Casting to the bare base type leaves that check to the same assignment, so a value that is too
 * long fails the same way on both transports when it is stored in a column or passed to a function, and a
 * domain's own CHECK still runs. An explicit cast to such a domain written in the SQL itself
 * (`${value}::code3`) is the exception: the value meets an explicit cast and is truncated, where
 * node-postgres refuses it. That limit is accepted (ADR-0002's addendum of 2026-11-16).
 */

// ---------------------------------------------------------------------------------------------
// SQL scanning
// ---------------------------------------------------------------------------------------------

/** A character an identifier may hold after its first. */
export const IDENT_CHAR = /[A-Za-z0-9_$\u0080-￿]/

/** A stretch of SQL: real code, or something Postgres reads as one token whose inside is not code. */
export interface SqlSegment {
    readonly text: string
    /** False for a string literal, a quoted identifier, a comment or a dollar-quoted body. */
    readonly code: boolean
}

/**
 * Splits SQL into code and the stretches that can hide a `$1`, a `:name` or a `;`. Both the dialect and
 * the test-only emulator read SQL through this one scanner, so they cannot disagree about where code is, with ONE
 * deliberate exception: the emulator's own parameter scan asks for `dataApiReading` (below).
 *
 * Postgres's own lexical rules, the parts that matter here: `'…'` (with `''`), `E'…'` (with backslash
 * escapes as well), `"…"` (with `""`), `--` to end of line, nested block comments, and `$tag$…$tag$`. A
 * `$` directly after an identifier character is part of that identifier, not a placeholder or a dollar
 * quote, and `$1` is code.
 *
 * `dataApiReading` is how the RDS Data API's own scanner, which finds the `:name` parameters before Postgres sees the
 * statement, appears to read a plain `'…'` literal: a backslash escapes the next character there too, so the `'` in
 * `'\'` does not close it, and the literal runs on to the next quote. Postgres, with `standard_conforming_strings` on
 * (the default), reads `'\'` as a complete one-character literal. Live, on 2026-11-24, an app's query with `ESCAPE '\'`
 * was refused with `syntax error at or near ":"` (safeinsights/sssb#201): a `:` reached Postgres, which a parameter
 * left in what the Data API took for a literal would explain (Postgres gets a bare `:kp1`). That is the whole observation; the escape rule, and that it reaches every
 * plain literal, is inferred from it (docs/runbooks/data-api.md, step 2, says how to check). The dialect never uses
 * this reading: it rewrites `$n` by Postgres's rules, which are what the SQL was written for.
 */
export function sqlSegments(sql: string, options: { dataApiReading?: boolean } = {}): SqlSegment[] {
    const plainBackslash = options.dataApiReading === true
    const segments: SqlSegment[] = []
    let code = ''
    let i = 0
    const literal = (stop: number) => {
        if (code) segments.push({ text: code, code: true })
        code = ''
        segments.push({ text: sql.slice(i, stop), code: false })
        i = stop
    }
    while (i < sql.length) {
        const ch = sql[i]!
        const next = sql[i + 1]
        const prev = i > 0 ? sql[i - 1]! : ''
        if (ch === '-' && next === '-') {
            const end = sql.indexOf('\n', i)
            literal(end === -1 ? sql.length : end)
        } else if (ch === '/' && next === '*') {
            literal(blockCommentEnd(sql, i))
        } else if (ch === "'") {
            const escapes =
                plainBackslash || ((prev === 'E' || prev === 'e') && !IDENT_CHAR.test(i > 1 ? sql[i - 2]! : ''))
            // Two string constants separated only by whitespace holding a newline are one constant, and a
            // continued E-string keeps its backslash escapes: `E'a'<newline>'\' $1'` is one string.
            let end = quotedEnd(sql, i, "'", escapes)
            for (let gap = CONTINUATION.exec(sql.slice(end)); gap; gap = CONTINUATION.exec(sql.slice(end))) {
                end = quotedEnd(sql, end + gap[0].length - 1, "'", escapes)
            }
            literal(end)
        } else if (ch === '"') {
            literal(quotedEnd(sql, i, '"', false))
        } else if (ch === '$' && !IDENT_CHAR.test(prev) && !/^\$\d/.test(sql.slice(i, i + 2))) {
            const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i))
            if (tag) {
                const close = sql.indexOf(tag[0], i + tag[0].length)
                literal(close === -1 ? sql.length : close + tag[0].length)
            } else {
                code += ch
                i += 1
            }
        } else {
            code += ch
            i += 1
        }
    }
    if (code) segments.push({ text: code, code: true })
    return segments
}

/**
 * Whitespace holding at least one newline (`\n` or a bare `\r`, both newlines to Postgres's lexer), then the `'` that
 * continues a string constant. A known limit: Postgres
 * also allows a `-- comment` in that gap (`'a' -- note<newline>'b'`), which this does not, so such SQL is split into
 * two literals here. Hand-written SQL only; Kysely never writes it.
 */
const CONTINUATION = /^[ \t\f]*[\r\n]\s*'/

const PLACEHOLDER = new RegExp(`(?<!${IDENT_CHAR.source})\\$(\\d+)`, 'g')

/**
 * Rewrites every `$n` placeholder that is real SQL — not inside a string literal, a quoted identifier,
 * a comment or a dollar-quoted body (`sqlSegments`) — with `replace(n)`. Returns the SQL unchanged when
 * it has none.
 */
export function rewritePlaceholders(sql: string, replace: (index: number) => string): string {
    return sqlSegments(sql)
        .map((segment) =>
            segment.code ? segment.text.replace(PLACEHOLDER, (_, n: string) => replace(Number(n))) : segment.text,
        )
        .join('')
}

/**
 * Whether `sql` is more than one statement: a `;` in code with anything after it but whitespace, comments
 * and further `;`. The Data API refuses multistatements, and a second statement is also where a COMMIT
 * could hide from the guard below.
 */
export function isMultistatement(sql: string): boolean {
    let ended = false
    for (const segment of sqlSegments(sql)) {
        if (!segment.code) {
            const comment = segment.text.startsWith('--') || segment.text.startsWith('/*')
            if (ended && !comment) return true
            continue
        }
        for (const ch of segment.text) {
            if (ch === ';') ended = true
            else if (ended && !/\s/.test(ch)) return true
        }
    }
    return false
}

function quotedEnd(sql: string, start: number, quote: string, backslashEscapes: boolean): number {
    let i = start + 1
    while (i < sql.length) {
        const ch = sql[i]!
        if (backslashEscapes && ch === '\\') {
            i += 2
        } else if (ch === quote) {
            if (sql[i + 1] === quote) i += 2
            else return i + 1
        } else {
            i += 1
        }
    }
    return sql.length
}

function blockCommentEnd(sql: string, start: number): number {
    let depth = 0
    let i = start
    while (i < sql.length) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
            depth += 1
            i += 2
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
            depth -= 1
            i += 2
            if (depth === 0) return i
        } else {
            i += 1
        }
    }
    return sql.length
}

/** The index past any whitespace and comments (and opening parentheses and `;`, if asked) from `i` on. */
function skipBlank(sql: string, i: number, punctuation: boolean): number {
    while (i < sql.length) {
        const ch = sql[i]!
        if (/\s/.test(ch) || (punctuation && (ch === '(' || ch === ';'))) {
            i += 1
        } else if (ch === '-' && sql[i + 1] === '-') {
            const end = sql.indexOf('\n', i)
            i = end === -1 ? sql.length : end + 1
        } else if (ch === '/' && sql[i + 1] === '*') {
            i = blockCommentEnd(sql, i)
        } else {
            break
        }
    }
    return i
}

/**
 * The statement's first keyword, lower-cased, past leading whitespace, comments, parentheses and `;` (an
 * empty statement first: `;commit` is a COMMIT).
 */
export function leadingKeyword(sql: string): string {
    const i = skipBlank(sql, 0, true)
    return (/^[A-Za-z_]+/.exec(sql.slice(i))?.[0] ?? '').toLowerCase()
}

/** The Data API names parameters; these are the names the rewritten SQL refers to. */
const parameterName = (index: number): string => `kp${index}`

/**
 * `(CAST(:kpN AS <type>))` — or `(:kpN)` when the describe step gave no usable type (none, or `unknown`).
 * Parenthesized, because a
 * placeholder can follow a colon (`arr[1:$1]`), and `1:CAST(` would make the Data API read a parameter
 * named `CAST`.
 */
export function castPlaceholder(index: number, type: string | undefined): string {
    const name = `:${parameterName(index)}`
    return type && type !== 'unknown' ? `(CAST(${name} AS ${type}))` : `(${name})`
}

/**
 * The statement to PREPARE when asking Postgres for `sql`'s parameter types. PREPARE refuses EXPLAIN, but
 * an EXPLAIN's parameters are its statement's, numbered the same, so the prefix (and its options) is
 * dropped for the question and kept for the statement itself.
 */
export function describableSql(sql: string): string {
    let i = skipBlank(sql, 0, false)
    const explain = /^explain\b/i.exec(sql.slice(i))
    if (!explain) return sql
    i += explain[0].length
    for (;;) {
        i = skipBlank(sql, i, false)
        const rest = sql.slice(i)
        const legacy = /^(?:analy[sz]e|verbose)\b/i.exec(rest)
        if (legacy) {
            i += legacy[0].length
            continue
        }
        // `(` opens an option list unless it opens the statement itself: `explain (select …)`. An option
        // list holds no parentheses of its own.
        if (rest.startsWith('(') && !/^\(\s*(?:select|with|values|table|\()/i.test(rest)) {
            const close = sql.indexOf(')', i)
            if (close === -1) return sql
            i = close + 1
            continue
        }
        return sql.slice(i)
    }
}

/** Statements that leave every table's columns as they were. */
const KEEPS_SCHEMA = new Set([
    'select',
    'insert',
    'update',
    'delete',
    'merge',
    'with',
    'values',
    'table',
    'explain',
    'set',
    'show',
    'savepoint',
    'release',
    'notify',
    'declare',
    'fetch',
    'move',
    'close',
    'copy',
    'analyze',
    'analyse',
    'refresh',
])

/**
 * Whether `sql` may change what another statement's parameters are, for everyone: anything but the statements above and
 * below, by its leading keyword. `DO` and `CALL` count, since they may. A `SELECT` of a function that alters a table is
 * not seen.
 */
export function mayChangeSchema(sql: string): boolean {
    const keyword = leadingKeyword(sql)
    return !KEEPS_SCHEMA.has(keyword) && !SETS_APART.has(keyword)
}

/** Statements that change no schema, but after which a transaction's answers and everyone else's are not each other's. */
const SETS_APART = new Set(['lock', 'rollback', 'truncate', 'reset', 'discard'])

/**
 * Whether what the transaction that sends `sql` knows of a statement is its own from then on, though the schema is as it was:
 * a lock a PREPARE waits for, a `ROLLBACK TO` that takes a change back, or a `search_path` of its own or reset, under which
 * the same name is another table.
 */
export function setsApart(sql: string): boolean {
    return SETS_APART.has(leadingKeyword(sql)) || /search_path/i.test(sql)
}

// ---------------------------------------------------------------------------------------------
// What the Data API cannot do
// ---------------------------------------------------------------------------------------------

/** Statements that open, end or abandon a transaction by SQL instead of through the Data API's calls. */
const TRANSACTION_CONTROL = new Set(['begin', 'start', 'commit', 'end', 'abort', 'rollback'])

/** Statements whose only effect is session state, which AWS resets (`DISCARD ALL`) between calls. */
const SESSION_STATE = new Set(['set', 'reset', 'prepare', 'deallocate', 'discard', 'listen', 'unlisten', 'load'])

/**
 * Why `sql` cannot run as written through the Data API, or `null` if it can. Checked before every call,
 * so the failure names the cause instead of the statement silently doing nothing:
 *
 * - transaction control in SQL (`BEGIN`, `COMMIT`, …) bypasses BeginTransaction/CommitTransaction, and
 *   outside a transaction would be committed by the call that sent it. `ROLLBACK TO` (a savepoint) is
 *   fine inside a transaction.
 * - outside a transaction, a statement that only changes session state (`SET`, `SET ROLE`, `PREPARE`,
 *   a temporary table, `set_config(…, false)`, a session-level advisory lock) is lost before the next
 *   call, because the Data API resets the connection with `DISCARD ALL` whenever it reuses it. `SET LOCAL`
 *   would be a no-op.
 *
 * A heuristic over the leading keyword, not a parser: it exists to fail loudly on the mistakes someone
 * would actually make, and it does not claim to catch an alias.
 */
export function unsupportedStatement(sql: string, inTransaction: boolean): string | null {
    if (isMultistatement(sql)) {
        return 'more than one statement in one call — the Data API refuses multistatements; send each statement on its own'
    }
    const keyword = leadingKeyword(sql)
    if (TRANSACTION_CONTROL.has(keyword)) {
        const savepoint = keyword === 'rollback' && /^\s*rollback\s+to\b/i.test(sql.replace(/^[\s(]+/, ''))
        if (!(inTransaction && savepoint)) {
            return `\`${keyword.toUpperCase()}\` in SQL bypasses the Data API's transactions — use db.transaction() or withTenant()`
        }
    }
    if (!inTransaction) {
        if (SESSION_STATE.has(keyword)) {
            return `\`${keyword.toUpperCase()}\` outside a transaction is lost before the next Data API call (the connection is reset with DISCARD ALL) — run it inside db.transaction() or withTenant()`
        }
        if (keyword === 'create' && /^\s*create\s+(?:global\s+|local\s+)?temp(?:orary)?\b/i.test(sql)) {
            return 'a temporary table outside a transaction is dropped before the next Data API call — create and use it inside one transaction'
        }
        if (/set_config\s*\([^)]*,\s*false\s*\)/i.test(sql)) {
            return '`set_config(…, false)` outside a transaction is lost before the next Data API call — use set_config(…, true) inside a transaction'
        }
        if (/pg_(?:try_)?advisory_lock(?:_shared)?\s*\(/i.test(sql)) {
            return 'a session-level advisory lock outside a transaction is released by the connection reset before the next Data API call — take pg_advisory_xact_lock inside a transaction'
        }
    }
    return null
}

// ---------------------------------------------------------------------------------------------
// Values in
// ---------------------------------------------------------------------------------------------

/**
 * One parameter, as a string the server parses with the type's own input function (the explicit CAST
 * in the SQL), or as a NULL. Follows what node-postgres sends for the same JS value, so a value means
 * the same thing on both transports: a plain object is JSON, an array is a Postgres array literal, a byte
 * array is `\x` hex. A `Date` is the same instant, written in UTC where node-postgres writes local time
 * with an offset. That is identical for a `timestamptz` (SSSB's only instant type; its dates travel as
 * strings); a `date` or `timestamp` target would differ in a process not running in UTC, which Lambda is.
 */
export function toSqlParameter(index: number, value: unknown): SqlParameter {
    const name = parameterName(index)
    if (value === null || value === undefined) return { name, value: { isNull: true } }
    return { name, value: { stringValue: serializeValue(value) } }
}

function serializeValue(value: unknown): string {
    if (Array.isArray(value)) return arrayLiteral(value)
    return serializeScalar(value)
}

function serializeScalar(value: unknown): string {
    if (typeof value === 'string') return value
    if (typeof value === 'number' || typeof value === 'bigint') return String(value)
    if (typeof value === 'boolean') return value ? 'true' : 'false'
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) throw new TypeError('cannot send an invalid Date to the database')
        return postgresInstant(value)
    }
    if (value instanceof Uint8Array) return `\\x${Buffer.from(value).toString('hex')}`
    return JSON.stringify(value)
}

/**
 * A statement's parameters as `public.sssb_tenant_read` takes them (migration 0048): one JSON array of the texts
 * `toSqlParameter` would send, null for a NULL. JSON has no half of a surrogate pair, which Postgres would refuse there;
 * node-postgres sends one as U+FFFD, and so does this.
 */
export function readParameters(values: readonly unknown[]): string {
    return JSON.stringify(
        values.map((value) =>
            value === null || value === undefined ? null : serializeValue(value).replace(/\p{Surrogate}/gu, '\ufffd'),
        ),
    )
}

/**
 * A Date as an instant Postgres's timestamp input reads. `toISOString` writes a year outside 1-9999 in its
 * expanded form (`-000043-…`, `+010000-…`), which Postgres refuses ("time zone displacement out of range"), where
 * node-postgres sends such a Date and Postgres stores it. So a year before 1 is written as its BC year (JavaScript's
 * year 0 is 1 BC, -43 is 44 BC) with Postgres's ` BC` suffix, and a year after 9999 with its digits unpadded.
 */
function postgresInstant(value: Date): string {
    const year = value.getUTCFullYear()
    const iso = value.toISOString()
    if (year >= 1 && year <= 9999) return iso
    const rest = iso.slice(iso.indexOf('-', 1))
    return year < 1 ? `${String(1 - year).padStart(4, '0')}${rest} BC` : `${year}${rest}`
}

function arrayLiteral(values: readonly unknown[]): string {
    const items = values.map((item) => {
        if (item === null || item === undefined) return 'NULL'
        if (Array.isArray(item)) return arrayLiteral(item)
        return `"${serializeScalar(item).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    })
    return `{${items.join(',')}}`
}

// ---------------------------------------------------------------------------------------------
// Values out
// ---------------------------------------------------------------------------------------------

/**
 * One result row, keyed by column label, each value decoded to what node-postgres returns through SSSB's
 * pg adapter (../real/db.ts): `int8`/`numeric` as strings (but `numeric[]` elements as numbers, as
 * node-postgres has it), `json`/`jsonb` parsed, `timestamptz` as a `Date` (`±Infinity` for infinity),
 * `date` as the wire string, `bytea` as a Buffer, arrays element by element (but an array of a type node-postgres
 * has no array parser for, an enum's say, as Postgres's text form, `{happy,sad}`). Types SSSB's migrations do
 * not use and node-postgres parses into objects (`interval`) come back as the Data API's string.
 */
export function decodeRow(record: readonly Field[], columns: readonly ColumnMetadata[]): Record<string, unknown> {
    const row: Record<string, unknown> = {}
    columns.forEach((column, i) => {
        row[column.label || column.name || `?column?`] = decodeField(record[i], column.typeName ?? '')
    })
    return row
}

export function decodeField(field: Field | undefined, typeName: string): unknown {
    if (!field || field.isNull) return null
    const type = typeName.toLowerCase().replace(/^"|"$/g, '')
    if (field.arrayValue !== undefined) {
        const baseType = type.replace(/^_/, '')
        // node-postgres returns an array of a type it has no parser for (an enum's, `bit[]`, `name[]`) as Postgres's
        // text form, `{happy,sad}`, not as a JS array: so does this, or the two transports would disagree.
        if (!PG_PARSED_ARRAYS.has(baseType)) return arrayText(field.arrayValue)
        return decodeArray(field.arrayValue, baseType)
    }
    const raw = field.stringValue ?? field.longValue ?? field.doubleValue ?? field.booleanValue ?? field.blobValue
    return decodeScalar(raw, type)
}

/**
 * The element types whose arrays node-postgres parses into a JS array: pg-types' text parsers (pg 8), named as
 * `pg_type.typname` names them (`bpchar` is `char(n)`; `char`, the one-byte type, has none).
 */
const PG_PARSED_ARRAYS: ReadonlySet<string> = new Set([
    'bool',
    'bpchar',
    'bytea',
    'cidr',
    'date',
    'float4',
    'float8',
    'inet',
    'int2',
    'int4',
    'int8',
    'interval',
    'json',
    'jsonb',
    'macaddr',
    'money',
    'numeric',
    'numrange',
    'oid',
    'point',
    'regproc',
    'text',
    'time',
    'timestamp',
    'timestamptz',
    'timetz',
    'uuid',
    'varchar',
])

/** An array as Postgres's text output writes it: `{a,"b c",NULL,{1,2}}`. */
function arrayText(value: ArrayValue): string {
    if (value.arrayValues) return `{${value.arrayValues.map((inner) => (inner ? arrayText(inner) : 'NULL')).join(',')}}`
    const items: readonly unknown[] =
        value.stringValues ?? value.longValues ?? value.doubleValues ?? value.booleanValues ?? []
    return `{${items.map((item) => (item === null || item === undefined ? 'NULL' : arrayTextItem(String(item)))).join(',')}}`
}

/** One element of Postgres's array output: quoted, with `"` and `\` escaped, when it would not read back bare. */
function arrayTextItem(item: string): string {
    if (item !== '' && !/[{}",\\\s]/.test(item) && item.toUpperCase() !== 'NULL') return item
    return `"${item.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function decodeArray(value: ArrayValue, baseType: string): unknown[] {
    if (value.arrayValues) return value.arrayValues.map((inner) => (inner ? decodeArray(inner, baseType) : null))
    const items: readonly unknown[] =
        value.stringValues ?? value.longValues ?? value.doubleValues ?? value.booleanValues ?? []
    const elementType = elementTypeOf(baseType)
    return items.map((item) => (item === null || item === undefined ? null : decodeScalar(item, elementType)))
}

/** `format_type`'s names for the types this decodes that `pg_type.typname` names otherwise. */
const TYPNAME: Readonly<Record<string, string>> = {
    bigint: 'int8',
    boolean: 'bool',
    'character varying': 'varchar',
    'double precision': 'float8',
    integer: 'int4',
    real: 'float4',
    smallint: 'int2',
    'time with time zone': 'timetz',
    'time without time zone': 'time',
    'timestamp with time zone': 'timestamptz',
    'timestamp without time zone': 'timestamp',
}

/**
 * A value given as its type's output text, which is how node-postgres gets every value and how `public.sssb_tenant_read`
 * returns one, as the JS value `decodeField` makes of the same value. `type` is the type's name as `format_type` gives it.
 */
export function decodeText(text: string, type: string): unknown {
    const isArray = type.endsWith('[]')
    const formatted = isArray ? type.slice(0, -2) : type
    const name = TYPNAME[formatted] ?? formatted
    if (!isArray) return decodeScalar(text, name)
    // An array node-postgres has no parser for is its text, as in `decodeField`.
    if (!PG_PARSED_ARRAYS.has(name)) return text
    const elementType = elementTypeOf(name)
    const decode = (item: ArrayText[number]): unknown =>
        Array.isArray(item) ? item.map(decode) : decodeScalar(item, elementType)
    return parseArrayText(text).map(decode)
}

export type ArrayText = (string | null | ArrayText)[]

/** Postgres's array output, `{a,"b \\"c\\"",NULL,{1,2}}`, past the bounds (`[0:1]=`) it writes when they are not from 1. */
export function parseArrayText(text: string): ArrayText {
    let i = text.indexOf('{')
    const list = (): ArrayText => {
        const items: ArrayText = []
        i += 1
        while (i < text.length && text[i] !== '}') {
            if (text[i] === '{') items.push(list())
            else if (text[i] === '"') {
                const end = quotedEnd(text, i, '"', true)
                items.push(text.slice(i + 1, end - 1).replace(/\\(.)/gs, '$1'))
                i = end
            } else {
                const start = i
                while (i < text.length && text[i] !== ',' && text[i] !== '}') i += 1
                const item = text.slice(start, i)
                items.push(item === 'NULL' ? null : item)
            }
            if (text[i] === ',') i += 1
        }
        i += 1
        return items
    }
    return list()
}

/** node-postgres parses `numeric[]` elements as floats while a bare `numeric` stays a string. */
const elementTypeOf = (baseType: string): string => (baseType === 'numeric' ? 'float8' : baseType)

function decodeScalar(raw: unknown, type: string): unknown {
    if (raw === undefined || raw === null) return null
    switch (type) {
        // PgJDBC names an auto-increment column `serial`/`bigserial`, not its storage type.
        case 'int2':
        case 'int4':
        case 'oid':
        case 'serial':
        case 'smallserial':
        case 'float4':
        case 'float8':
            return Number(raw)
        case 'int8':
        case 'bigserial':
        case 'numeric':
        case 'money':
            return String(raw)
        case 'bool':
            return typeof raw === 'boolean' ? raw : raw === 't' || raw === 'true'
        case 'json':
        case 'jsonb':
            return JSON.parse(String(raw))
        case 'timestamptz':
            return parseTimestamp(String(raw), true)
        case 'timestamp':
            return parseTimestamp(String(raw), false)
        case 'bytea':
            return raw instanceof Uint8Array ? Buffer.from(raw) : byteaOf(String(raw))
        default:
            return raw
    }
}

/** A `bytea`'s output text: hex after `\x`, or, under `bytea_output = 'escape'`, its bytes with `\\` and `\ooo` escaped. */
function byteaOf(text: string): Buffer {
    if (text.startsWith('\\x')) return Buffer.from(text.slice(2), 'hex')
    const bytes = text.replace(/\\(?:\\|([0-7]{3}))/g, (_, octal: string | undefined) =>
        octal === undefined ? '\\' : String.fromCharCode(Number.parseInt(octal, 8)),
    )
    return Buffer.from(bytes, 'latin1')
}

const TIMESTAMP = /^(\d{4,})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)(?:\.(\d+))?(Z|[+-]\d\d(?::?\d\d){0,2})?( BC)?$/

/**
 * The Data API returns `timestamptz` as a UTC wall-clock string (`2026-11-16 23:00:00.123456`), and
 * node-postgres returns a `Date`; this makes the first into the second, as node-postgres would: `±Infinity`
 * for `±infinity`, a negative year for `BC`, years below 100 as themselves (not 19xx). A `timestamp`
 * without a zone is read as local time, as node-postgres does. Sub-millisecond digits are truncated, as a
 * `Date` holds no more. Anything unparseable comes back as the string.
 */
function parseTimestamp(value: string, utc: boolean): Date | number | string {
    if (value === 'infinity') return Infinity
    if (value === '-infinity') return -Infinity
    const m = TIMESTAMP.exec(value)
    if (!m) return value
    const [, y, mo, d, h, mi, s, frac, zone, bc] = m
    const year = bc ? 1 - Number(y) : Number(y)
    const ms = Number((frac ?? '').padEnd(3, '0').slice(0, 3))
    const date = new Date(0)
    if (utc || zone) {
        // setUTCFullYear, not Date.UTC: Date.UTC reads a year below 100 as 19xx.
        date.setUTCFullYear(year, Number(mo) - 1, Number(d))
        date.setUTCHours(Number(h), Number(mi), Number(s), ms)
        if (zone && zone !== 'Z') {
            const sign = zone.startsWith('-') ? -1 : 1
            // With seconds before a place had standard time: Postgres writes 1880's Denver as `-06:59:56`.
            const [zh, zm, zs] = zone
                .slice(1)
                .replace(/:/g, '')
                .match(/^(\d\d)(\d\d)?(\d\d)?$/)!
                .slice(1)
            date.setTime(date.getTime() - sign * (Number(zh) * 3600 + Number(zm ?? 0) * 60 + Number(zs ?? 0)) * 1000)
        }
        return date
    }
    date.setFullYear(year, Number(mo) - 1, Number(d))
    date.setHours(Number(h), Number(mi), Number(s), ms)
    return date
}

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

/**
 * A database error from the Data API, carrying what SSSB's code reads from a node-postgres error:
 * `code` (the SQLSTATE) and, where Postgres names one, `constraint`. The Data API returns only a
 * message, sometimes ending `; SQLState: 23505` and sometimes not, so the SQLSTATE is taken from the
 * message when present and otherwise derived from Postgres's own wording for the errors code acts on.
 * The original error is the `cause`.
 */
export class RdsDataDatabaseError extends Error {
    readonly code: string | undefined
    readonly constraint: string | undefined

    constructor(message: string, code: string | undefined, constraint: string | undefined, cause: unknown) {
        super(message, { cause })
        this.name = 'RdsDataDatabaseError'
        this.code = code
        this.constraint = constraint
    }
}

/**
 * What CommitTransaction's `transactionStatus` says happened. The API reference lists no values; AWS's
 * own CLI example answers a commit with "Transaction Committed", and step 1 of docs/runbooks/data-api.md
 * records what a live cluster sends. Anything else is not taken for a commit.
 */
export function commitOutcome(status: string | undefined): 'committed' | 'rolled back' | 'unknown' {
    const said = status?.trim().toLowerCase()
    if (said === 'transaction committed') return 'committed'
    if (said !== undefined && /\brollback\b|\brolled back\b/.test(said)) return 'rolled back'
    return 'unknown'
}

/** Raised before a call is made, for something the Data API cannot do (see unsupportedStatement). */
export class RdsDataUnsupportedError extends Error {
    constructor(message: string) {
        super(`RDS Data API: ${message}`)
        this.name = 'RdsDataUnsupportedError'
    }
}

const MESSAGE_CODES: readonly [RegExp, string][] = [
    [/duplicate key value violates unique constraint "([^"]+)"/, '23505'],
    [/violates foreign key constraint "([^"]+)"/, '23503'],
    [/violates check constraint "([^"]+)"/, '23514'],
    [/violates exclusion constraint "([^"]+)"/, '23P01'],
    [/violates not-null constraint/, '23502'],
    [/new row violates row-level security policy/, '42501'],
    [/permission denied for/, '42501'],
    [/could not serialize access/, '40001'],
    [/deadlock detected/, '40P01'],
    // A `lock_timeout` that ran out: on an advisory lock's wait as on a row's.
    [/canceling statement due to lock timeout/, '55P03'],
    [/relation "[^"]+" does not exist/, '42P01'],
    [/cannot execute .{1,80} in a read-only transaction/, '25006'],
]

const DATABASE_ERROR_NAMES = new Set(['DatabaseErrorException', 'BadRequestException'])

export function normalizeDatabaseError(error: unknown): unknown {
    if (!(error instanceof Error) || !DATABASE_ERROR_NAMES.has(error.name)) return error
    const message = error.message
    const stated = /SQLState:\s*([0-9A-Z]{5})/.exec(message)?.[1]
    let code = stated
    let constraint: string | undefined
    for (const [pattern, patternCode] of MESSAGE_CODES) {
        const match = pattern.exec(message)
        if (!match) continue
        code ??= patternCode
        constraint = match[1]
        break
    }
    return new RdsDataDatabaseError(message, code, constraint, error)
}
