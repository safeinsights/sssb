import { describe, expect, it } from 'vitest'
import {
    castPlaceholder,
    commitOutcome,
    decodeField,
    decodeText,
    describableSql,
    isMultistatement,
    mayChangeSchema,
    setsApart,
    leadingKeyword,
    normalizeDatabaseError,
    RdsDataDatabaseError,
    readParameters,
    rewritePlaceholders,
    sqlSegments,
    toSqlParameter,
    unsupportedStatement,
} from './rds-data-codec'

/**
 * The pure rules of the RDS Data API dialect. The contract suite (./rds-data.contract.test.ts) proves
 * them composed against real Postgres; these pin the edges that suite would only meet by chance.
 */

const mark = (sql: string) => rewritePlaceholders(sql, (n) => `<${n}>`)

describe('sqlSegments: the Data API reading of a plain literal (safeinsights/sssb#201)', () => {
    const codeOf = (sql: string, dataApiReading: boolean) =>
        sqlSegments(sql, { dataApiReading })
            .filter((segment) => segment.code)
            .map((segment) => segment.text)
            .join('|')

    it("reads `'\\'` as a complete literal by Postgres's rules, and as one that runs on by the Data API's", () => {
        const sql = String.raw`select 'a' like 'a' escape '\' and :p = 1`
        expect(codeOf(sql, false)).toBe('select | like | escape | and :p = 1')
        // the escaped quote does not close it: nothing after `escape` is code, so `:p` is no parameter
        expect(codeOf(sql, true)).toBe('select | like | escape ')
        expect(sqlSegments(sql)).toEqual(sqlSegments(sql, {}))
    })

    it('reads the spellings both agree on the same way: an escaped backslash, an E-string, a doubled quote, no backslash', () => {
        for (const sql of [
            String.raw`select '\\' x, :p`,
            String.raw`select E'\\' x, :p`,
            String.raw`select E'\'' x, :p`,
            "select 'it''s' x, :p",
            'select chr(92) x, :p',
            String.raw`select '\a\b' x, :p`,
        ]) {
            expect(codeOf(sql, true), sql).toBe(codeOf(sql, false))
        }
    })

    it('leaves $n and comments as the default reading has them, since only the emulator asks for the other reading', () => {
        // the dialect rewrites by Postgres's rules: the `$1` after the complete literal is a placeholder
        expect(mark(String.raw`select '\' $1, $1`)).toBe(String.raw`select '\' <1>, <1>`)
        expect(sqlSegments(String.raw`select '\' -- :p`).map((segment) => segment.code)).toEqual([
            true,
            false,
            true,
            false,
        ])
    })
})

describe('rewritePlaceholders: only real `$n` placeholders are rewritten', () => {
    it.each([
        ['select $1, $2', 'select <1>, <2>'],
        ['select $12', 'select <12>'],
        ["select '$1', $1", "select '$1', <1>"],
        ["select 'it''s $1', $1", "select 'it''s $1', <1>"],
        ["select E'\\' $1', $1", "select E'\\' $1', <1>"],
        ['select "col$1", $1', 'select "col$1", <1>'],
        ['select a$1 from t where x = $1', 'select a$1 from t where x = <1>'],
        ['select $1 -- and $2\n, $3', 'select <1> -- and $2\n, <3>'],
        ['select /* $1 /* nested $2 */ still */ $3', 'select /* $1 /* nested $2 */ still */ <3>'],
        ['do $$ begin perform $1; end $$', 'do $$ begin perform $1; end $$'],
        ['select $fn$ $1 $fn$, $1', 'select $fn$ $1 $fn$, <1>'],
        ['select $1::uuid', 'select <1>::uuid'],
    ])('%s', (sql, expected) => {
        expect(mark(sql)).toBe(expected)
    })

    it('casts to the type Postgres inferred, or leaves an unknown bare — parenthesized either way', () => {
        expect(castPlaceholder(3, 'timestamp with time zone')).toBe('(CAST(:kp3 AS timestamp with time zone))')
        expect(castPlaceholder(1, 'unknown')).toBe('(:kp1)')
        expect(castPlaceholder(1, undefined)).toBe('(:kp1)')
        // after a colon (an array slice) the parentheses are what stop `:CAST` reading as a parameter name
        expect(rewritePlaceholders('select a[1:$1]', (n) => castPlaceholder(n, 'integer'))).toBe(
            'select a[1:(CAST(:kp1 AS integer))]',
        )
    })

    it('describes an EXPLAIN by its statement, whose parameters are the same', () => {
        expect(describableSql('explain select * from t where id = $1')).toBe('select * from t where id = $1')
        expect(describableSql('EXPLAIN (FORMAT JSON, ANALYZE) select $1')).toBe('select $1')
        expect(describableSql('explain analyze verbose select $1')).toBe('select $1')
        expect(describableSql('select explain from t where x = $1')).toBe('select explain from t where x = $1')
        // a comment before it, the British spelling, and a parenthesised statement rather than options
        expect(describableSql('/* tag */ explain select $1')).toBe('select $1')
        expect(describableSql('-- why\nEXPLAIN ANALYSE select $1')).toBe('select $1')
        expect(describableSql('explain (select * from t where id = $1)')).toBe('(select * from t where id = $1)')
        expect(describableSql('explain (costs off) (with x as (select $1) table x)')).toBe(
            '(with x as (select $1) table x)',
        )
    })
})

describe('leadingKeyword', () => {
    it.each([
        ['  SELECT 1', 'select'],
        ['-- note\n/* block */ (select 1)', 'select'],
        ['with x as (select 1) insert into t select * from x', 'with'],
        [';commit', 'commit'],
        [' ; ;(commit)', 'commit'],
        ['', ''],
    ])('%j -> %s', (sql, keyword) => {
        expect(leadingKeyword(sql)).toBe(keyword)
    })
})

describe('commitOutcome: only "Transaction Committed" is a commit', () => {
    it.each([
        ['Transaction Committed', 'committed'],
        [' transaction committed ', 'committed'],
        ['Rollback Complete', 'rolled back'],
        ['Transaction rolled back', 'rolled back'],
        ['Transaction not committed', 'unknown'],
        ['', 'unknown'],
        [undefined, 'unknown'],
    ] as const)('%j -> %s', (status, outcome) => {
        expect(commitOutcome(status)).toBe(outcome)
    })
})

describe('isMultistatement: a `;` in code with more SQL after it', () => {
    it.each([
        ['select 1', false],
        ['select 1;', false],
        ['select 1 ; ; -- done\n/* really */', false],
        ["select ';' as a, E'\\';' as b, \"x;y\" as c -- ; commit", false],
        ['do $$ begin perform 1; perform 2; end $$', false],
        ['do $body$ begin perform 1; end $body$;', false],
        ['select 1 /* outer /* inner ; */ ; */', false],
        [';commit', true],
        ['select 1; commit', true],
        ["select 1; 'x'", true],
        ['do $$ begin perform 1; end $$; commit', true],
    ])('%j -> %s', (sql, expected) => {
        expect(isMultistatement(sql)).toBe(expected)
    })

    it('is refused by the guard, in a transaction or not', () => {
        expect(unsupportedStatement('select 1; select 2', true)).toMatch(/more than one statement/)
        expect(unsupportedStatement('select 1; select 2', false)).toMatch(/more than one statement/)
        expect(unsupportedStatement('select 1;', true)).toBeNull()
    })
})

describe('mayChangeSchema: anything not known to keep the schema', () => {
    it.each([
        'select 1',
        '/* tag */ (select 1)',
        'with a as (select 1) insert into t select * from a',
        'INSERT INTO t DEFAULT VALUES',
        'update t set a = 1',
        'delete from t',
        'merge into t using s on true when matched then do nothing',
        'values (1)',
        'explain select 1',
        'set local statement_timeout = 1000',
        'savepoint a',
        'release savepoint a',
        'truncate t',
        'lock table t',
        'rollback to savepoint a',
        'set local search_path = a, b',
        'notify changed',
        'fetch 10 from c',
        'refresh materialized view v',
        'reset all',
    ])('keeps it: %s', (sql) => {
        expect(mayChangeSchema(sql)).toBe(false)
    })
    it.each([
        'alter table t add column a int',
        '-- a note\ncreate table t (a int)',
        'drop table t',
        'comment on table t is null',
        'do $$ begin end $$',
        'call p()',
        'grant select on t to app_user',
        'something new',
    ])('may change it: %s', (sql) => {
        expect(mayChangeSchema(sql)).toBe(true)
    })
})

describe('setsApart: what makes a transaction’s answers its own', () => {
    it.each([
        ['lock table t', true],
        ['truncate t', true],
        ['rollback to savepoint a', true],
        ['set local search_path = a, b', true],
        ["select set_config('search_path', 'a', true)", true],
        ["select set_config('role', 'app_user', true)", false],
        ['insert into t default values', false],
        ['savepoint a', false],
        ['reset all', true],
        ['notify changed', false],
    ])('%s: %s', (sql, expected) => {
        expect(setsApart(sql)).toBe(expected)
    })
})

describe('unsupportedStatement: what the Data API cannot do is refused up front', () => {
    it('refuses session state outside a transaction, where DISCARD ALL would erase it', () => {
        expect(unsupportedStatement('SET ROLE app_user', false)).toMatch(/lost before the next Data API call/)
        expect(unsupportedStatement('set local role app_user', false)).toMatch(/lost/)
        expect(unsupportedStatement('PREPARE p AS select 1', false)).toMatch(/lost/)
        expect(unsupportedStatement('create temporary table t (x int)', false)).toMatch(/temporary table/)
        expect(unsupportedStatement("select set_config('a.b', 'x', false)", false)).toMatch(/set_config/)
        expect(unsupportedStatement('select pg_advisory_lock(42)', false)).toMatch(/advisory lock/)
        expect(unsupportedStatement('select pg_try_advisory_lock_shared(42)', false)).toMatch(/advisory lock/)
        // the transaction-scoped form is fine anywhere: it ends with the call's own transaction
        expect(unsupportedStatement('select pg_advisory_xact_lock(42)', false)).toBeNull()
    })

    it('allows the same inside a transaction, where it lasts until Commit', () => {
        expect(unsupportedStatement('SET LOCAL ROLE app_user', true)).toBeNull()
        expect(unsupportedStatement("select set_config('app.current_tenant', $1, true)", true)).toBeNull()
        expect(unsupportedStatement('create temp table t (x int)', true)).toBeNull()
    })

    it('refuses transaction control in SQL everywhere, except a savepoint rollback inside a transaction', () => {
        for (const sql of ['BEGIN', 'start transaction', 'COMMIT', 'end', 'rollback']) {
            expect(unsupportedStatement(sql, false)).toMatch(/bypasses the Data API's transactions/)
            expect(unsupportedStatement(sql, true)).toMatch(/bypasses/)
        }
        expect(unsupportedStatement('rollback to savepoint "a"', true)).toBeNull()
        expect(unsupportedStatement('release savepoint "a"', true)).toBeNull()
    })

    it('leaves ordinary statements alone', () => {
        expect(unsupportedStatement('select 1', false)).toBeNull()
        expect(unsupportedStatement('insert into t values ($1)', false)).toBeNull()
        expect(unsupportedStatement('create table t (x int)', false)).toBeNull()
    })
})

describe('toSqlParameter: every value goes as a string the explicit CAST parses, or as NULL', () => {
    it.each([
        ['a string', 'x', 'x'],
        ['a number', 42, '42'],
        ['a bigint', 9007199254740993n, '9007199254740993'],
        ['a boolean', false, 'false'],
        ['a Date, as its ISO instant', new Date('2026-11-16T23:04:05.678Z'), '2026-11-16T23:04:05.678Z'],
        ['bytes, as \\x hex', Buffer.from([0, 255]), '\\x00ff'],
        ['an object, as JSON', { a: [1, null] }, '{"a":[1,null]}'],
        [
            'an array, as a Postgres array literal',
            ['a', 'b,c', 'say "hi"', 'back\\slash', null],
            '{"a","b,c","say \\"hi\\"","back\\\\slash",NULL}',
        ],
        [
            'a nested array',
            [
                [1, 2],
                [3, null],
            ],
            '{{"1","2"},{"3",NULL}}',
        ],
    ])('%s', (_label, value, stringValue) => {
        expect(toSqlParameter(2, value)).toEqual({ name: 'kp2', value: { stringValue } })
    })

    it('null and undefined are NULL', () => {
        expect(toSqlParameter(1, null)).toEqual({ name: 'kp1', value: { isNull: true } })
        expect(toSqlParameter(1, undefined)).toEqual({ name: 'kp1', value: { isNull: true } })
    })

    it('a Date outside years 1-9999 goes in the form Postgres reads, as node-postgres stores it', () => {
        const at = (year: number) => {
            const date = new Date(Date.UTC(2000, 2, 15, 12, 0, 0))
            date.setUTCFullYear(year)
            return toSqlParameter(1, date).value?.stringValue
        }
        expect(at(-43)).toBe('0044-03-15T12:00:00.000Z BC')
        expect(at(0)).toBe('0001-03-15T12:00:00.000Z BC')
        expect(at(1)).toBe('0001-03-15T12:00:00.000Z')
        expect(at(9999)).toBe('9999-03-15T12:00:00.000Z')
        expect(at(10000)).toBe('10000-03-15T12:00:00.000Z')
        expect(at(275760 - 1)).toBe('275759-03-15T12:00:00.000Z')
    })

    it('an invalid Date is refused rather than sent as "Invalid Date"', () => {
        expect(() => toSqlParameter(1, new Date('nope'))).toThrow(/invalid Date/)
    })
})

describe('decodeField: what node-postgres would have returned through SSSB’s pg adapter', () => {
    it.each([
        ['int4 from a long', { longValue: 7 }, 'int4', 7],
        ['int4 from a string (longReturnType STRING)', { stringValue: '7' }, 'int4', 7],
        ['int8 stays a string', { stringValue: '9007199254740993' }, 'int8', '9007199254740993'],
        ['numeric stays a string', { stringValue: '1.50' }, 'numeric', '1.50'],
        ['float8', { doubleValue: 1.5 }, 'float8', 1.5],
        ['bool', { booleanValue: true }, 'bool', true],
        ['jsonb is parsed', { stringValue: '{"a":[1]}' }, 'jsonb', { a: [1] }],
        ['date stays the wire string', { stringValue: '2026-10-03' }, 'date', '2026-10-03'],
        ['uuid is a string', { stringValue: 'abc' }, 'uuid', 'abc'],
        ['an unknown type comes through as given', { stringValue: '1 day' }, 'interval', '1 day'],
        ['NULL', { isNull: true }, 'uuid', null],
    ])('%s', (_label, field, typeName, expected) => {
        expect(decodeField(field, typeName)).toEqual(expected)
    })

    it('timestamptz, a UTC wall-clock string, becomes the same instant as a Date (ms precision)', () => {
        expect(decodeField({ stringValue: '2026-11-16 23:04:05.678912' }, 'timestamptz')).toEqual(
            new Date('2026-11-16T23:04:05.678Z'),
        )
        expect(decodeField({ stringValue: '2026-11-16 23:04:05' }, 'timestamptz')).toEqual(
            new Date('2026-11-16T23:04:05Z'),
        )
        expect(decodeField({ stringValue: '2026-11-17 01:04:05+02' }, 'timestamptz')).toEqual(
            new Date('2026-11-16T23:04:05Z'),
        )
        expect(decodeField({ stringValue: 'not a time' }, 'timestamptz')).toBe('not a time')
    })

    it('timestamptz edge cases come back as node-postgres returns them', () => {
        expect(decodeField({ stringValue: 'infinity' }, 'timestamptz')).toBe(Infinity)
        expect(decodeField({ stringValue: '-infinity' }, 'timestamptz')).toBe(-Infinity)
        // a year below 100 is itself, not 19xx (Date.UTC's trap)
        expect((decodeField({ stringValue: '0050-01-01 00:00:00' }, 'timestamptz') as Date).toISOString()).toBe(
            '0050-01-01T00:00:00.000Z',
        )
        // BC is a negative year: 44 BC is astronomical year -43
        expect((decodeField({ stringValue: '0044-03-15 12:00:00 BC' }, 'timestamptz') as Date).getUTCFullYear()).toBe(
            -43,
        )
    })

    it('PgJDBC names auto-increment columns serial/bigserial; they decode as int4/int8 do', () => {
        expect(decodeField({ stringValue: '7' }, 'serial')).toBe(7)
        expect(decodeField({ stringValue: '9007199254740993' }, 'bigserial')).toBe('9007199254740993')
    })

    it('numeric[] elements are numbers, as node-postgres parses them, though a bare numeric stays a string', () => {
        expect(decodeField({ arrayValue: { stringValues: ['1.5', '2.25'] } }, '_numeric')).toEqual([1.5, 2.25])
    })

    it('bytea becomes a Buffer', () => {
        expect(decodeField({ blobValue: new Uint8Array([1, 2]) }, 'bytea')).toEqual(Buffer.from([1, 2]))
    })

    it('arrays decode element by element with the base type, nested and with NULLs', () => {
        expect(
            decodeField({ arrayValue: { stringValues: ['2026-10-03', null as unknown as string] } }, '_date'),
        ).toEqual(['2026-10-03', null])
        expect(
            decodeField(
                { arrayValue: { arrayValues: [{ stringValues: ['1', '2'] }, { stringValues: ['3'] }] } },
                '_int4',
            ),
        ).toEqual([[1, 2], [3]])
    })
})

describe('decodeText: a value from its type’s output text, as decodeField has it from a field', () => {
    it.each([
        ['7', 'integer', 7],
        ['7', 'smallint', 7],
        ['9007199254740993', 'bigint', '9007199254740993'],
        ['1.50', 'numeric', '1.50'],
        ['1.5', 'double precision', 1.5],
        ['NaN', 'real', NaN],
        ['t', 'boolean', true],
        ['f', 'boolean', false],
        ['{"a":[1]}', 'jsonb', { a: [1] }],
        ['\\x00ff', 'bytea', Buffer.from([0, 255])],
        ['\\x', 'bytea', Buffer.from([])],
        // `bytea_output = 'escape'`: a zero byte, 255, an `a` and a backslash.
        ['\\000\\377a\\\\', 'bytea', Buffer.from([0, 255, 97, 92])],
        ['2026-10-03', 'date', '2026-10-03'],
        ['1879-12-31 17:00:04-06:59:56', 'timestamp with time zone', new Date('1880-01-01T00:00:00Z')],
        ['1880-01-01 05:21:10+05:21:10', 'timestamp with time zone', new Date('1880-01-01T00:00:00Z')],
        ['2026-11-16 23:04:05.678+00', 'timestamp with time zone', new Date('2026-11-16T23:04:05.678Z')],
        ['2026-11-16 23:04:05', 'timestamp without time zone', new Date(2026, 10, 16, 23, 4, 5)],
        ['x', 'character varying', 'x'],
        ['ebb', 'public.tide', 'ebb'],
    ])('%s of %s', (text, type, expected) => {
        expect(decodeText(text, type)).toEqual(expected)
    })

    it.each([
        ['{}', 'integer[]', []],
        ['{1,NULL,3}', 'integer[]', [1, null, 3]],
        ['{{1,2},{3,4}}', 'integer[]', [[1, 2], [3, 4]]], // prettier-ignore
        // Bounds, which Postgres writes when an array does not start at 1.
        ['[0:1]={5,6}', 'integer[]', [5, 6]],
        ['{1.5,2}', 'numeric[]', [1.5, 2]],
        ['{t,f}', 'boolean[]', [true, false]],
        ['{a,"b c","","NULL","null",NULL}', 'text[]', ['a', 'b c', '', 'NULL', 'null', null]],
        ['{"a \\"b\\" \\\\ c","x,y","{z}"}', 'text[]', ['a "b" \\ c', 'x,y', '{z}']],
        ['{"{\\"a\\": 1}"}', 'jsonb[]', [{ a: 1 }]],
        ['{"2026-11-16 23:04:05+00"}', 'timestamp with time zone[]', [new Date('2026-11-16T23:04:05Z')]],
        // One node-postgres has no parser for is left as its text.
        ['{ebb,"flood tide"}', 'public.tide[]', '{ebb,"flood tide"}'],
    ])('%s of %s', (text, type, expected) => {
        expect(decodeText(text, type)).toEqual(expected)
    })
})

describe('readParameters: a statement’s parameters as one JSON array', () => {
    it('sends each as the text it goes as on its own, and a NULL as null', () => {
        const at = new Date('2026-11-16T23:04:05.678Z')
        const values = ['a "b"', 7n, true, at, ['x', null], { k: 1 }, new Uint8Array([1]), null, undefined]
        const alone = values.map((value, i) => toSqlParameter(i + 1, value).value?.stringValue ?? null)
        expect(JSON.parse(readParameters(values))).toEqual(alone)
        expect(readParameters([])).toBe('[]')
    })

    it('sends half a surrogate pair as U+FFFD, as node-postgres does, and a whole one as it is', () => {
        expect(JSON.parse(readParameters(['a\ud83d', '\ude00b', '\ud83d\ude00']))).toEqual(['a\ufffd', '\ufffdb', '😀'])
    })
})

describe('normalizeDatabaseError: code and constraint where node-postgres would put them', () => {
    const awsError = (name: string, message: string) => Object.assign(new Error(message), { name })

    it('takes the SQLSTATE the message states', () => {
        const error = normalizeDatabaseError(
            awsError('DatabaseErrorException', 'ERROR: database "x" does not exist; SQLState: 3D000'),
        )
        expect(error).toBeInstanceOf(RdsDataDatabaseError)
        expect((error as RdsDataDatabaseError).code).toBe('3D000')
    })

    it('derives it from Postgres’s wording when the message has none', () => {
        const unique = normalizeDatabaseError(
            awsError(
                'DatabaseErrorException',
                'ERROR: duplicate key value violates unique constraint "tickets_tenant_ref_idx"',
            ),
        ) as RdsDataDatabaseError
        expect([unique.code, unique.constraint]).toEqual(['23505', 'tickets_tenant_ref_idx'])

        const rls = normalizeDatabaseError(
            awsError('BadRequestException', 'ERROR: new row violates row-level security policy for table "jobs"'),
        ) as RdsDataDatabaseError
        expect(rls.code).toBe('42501')
        expect(String(rls)).toMatch(/row-level security/)
    })

    it("reads a lock_timeout's wording as 55P03, lock_not_available (safeinsights/sssb#1143)", () => {
        const late = normalizeDatabaseError(
            awsError('DatabaseErrorException', 'ERROR: canceling statement due to lock timeout'),
        ) as RdsDataDatabaseError
        expect([late.code, late.constraint]).toEqual(['55P03', undefined])
    })

    it('a stated SQLSTATE wins, and the constraint is still read', () => {
        const error = normalizeDatabaseError(
            awsError(
                'DatabaseErrorException',
                'ERROR: duplicate key value violates unique constraint "k"; SQLState: 23505',
            ),
        ) as RdsDataDatabaseError
        expect([error.code, error.constraint]).toEqual(['23505', 'k'])
    })

    it('passes every other error through untouched', () => {
        const timeout = awsError('StatementTimeoutException', 'timed out')
        expect(normalizeDatabaseError(timeout)).toBe(timeout)
        expect(normalizeDatabaseError('not an error')).toBe('not an error')
    })
})

describe('decodeField: an array of a type node-postgres has no parser for', () => {
    it('comes back as Postgres text, as node-postgres returns it (an enum[], bit[], name[])', () => {
        expect(decodeField({ arrayValue: { stringValues: ['happy', 'sad'] } }, '_mood')).toBe('{happy,sad}')
        expect(decodeField({ arrayValue: { stringValues: ['101', '0'] } }, '_bit')).toBe('{101,0}')
        expect(
            decodeField(
                {
                    arrayValue: {
                        stringValues: ['a b', 'with,comma', 'q"uote', 'back\\slash', '', 'null', null as never],
                    },
                },
                '_name',
            ),
        ).toBe('{"a b","with,comma","q\\"uote","back\\\\slash","","null",NULL}')
        expect(
            decodeField({ arrayValue: { arrayValues: [{ stringValues: ['a'] }, { stringValues: ['b'] }] } }, '_mood'),
        ).toBe('{{a},{b}}')
    })

    it('a type it does parse still comes back as an array', () => {
        expect(decodeField({ arrayValue: { stringValues: ['x', 'y'] } }, '_text')).toEqual(['x', 'y'])
        expect(decodeField({ arrayValue: { longValues: [1, 2] } }, '_int4')).toEqual([1, 2])
    })
})

describe('rewritePlaceholders: a string constant continued on the next line is one string', () => {
    it("an E-string's continuation keeps its backslash escapes, so a $1 inside it is not a placeholder", () => {
        expect(rewritePlaceholders("select E'a'\n'\\' $1', $1", (n) => `<P${n}>`)).toBe("select E'a'\n'\\' $1', <P1>")
    })

    it('a bare carriage return is a newline to Postgres, so it continues the string too', () => {
        expect(rewritePlaceholders("select E'a'\r'\\' $1', $1", (n) => `<P${n}>`)).toBe("select E'a'\r'\\' $1', <P1>")
        expect(rewritePlaceholders("select E'a'\r\n  '\\' $1', $1", (n) => `<P${n}>`)).toBe(
            "select E'a'\r\n  '\\' $1', <P1>",
        )
    })

    it('a plain continuation is one string too; on one line, two strings are two', () => {
        expect(rewritePlaceholders("select 'a'\n  'b $1', $1", (n) => `<P${n}>`)).toBe("select 'a'\n  'b $1', <P1>")
        expect(rewritePlaceholders("select 'a' 'b', $1", (n) => `<P${n}>`)).toBe("select 'a' 'b', <P1>")
    })
})
