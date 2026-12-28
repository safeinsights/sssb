import { describe, expect, it } from 'vitest'
import { statedTypes } from './rds-data-casts'

describe('statedTypes', () => {
    it.each([
        ['select $1::uuid', ['uuid']],
        ['select $1 :: UUID', ['uuid']],
        ['select cast($1 as uuid)', ['uuid']],
        ['select CAST\n( $1\tAS int ) + $2::int8', ['integer', 'bigint']],
        ['select $2::text, $1::jsonb', ['jsonb', 'text']],
        ['select $1::text::uuid', ['text']],
        ['select cast($1::text as uuid)', ['text']],
        ['select $1::numeric(10, 2), $2::varchar(3)', ['numeric', 'character varying']],
        ['select $1::timestamptz(3)', ['timestamp with time zone']],
        ['select $1::uuid[], $2::int[3], $3::text[][]', ['uuid[]', 'integer[]', 'text[]']],
        ['select ($1::int[])[1]', ['integer[]']],
        ['select $1::uuid = id and $1::uuid <> other', ['uuid']],
        ['select $1/* the id */::uuid', ['uuid']],
        ["select '$2', $1::text -- $3", ['text']],
        ['select $1::date at time zone $2::text', ['date', 'text']],
        ['select a$1, $1::text', ['text']],
        [
            'select $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,$7::text,$8::text,$9::text,$10::bool',
            [...Array.from({ length: 9 }, () => 'text'), 'boolean'],
        ],
    ])('reads %s', (sql, types) => {
        expect(statedTypes(sql, types.length)).toEqual(types)
    })

    it.each([
        ['a parameter with no cast', 'select $1', 1],
        ['one also used without its cast', 'select $1::uuid where id = $1', 1],
        ['one beside another that has none', 'select $1::uuid where id = $2', 2],
        ['one cast to two types', 'select $1::uuid, $1::text', 1],
        ['one the statement never uses', 'select $1::uuid', 2],
        ['one it has no value for', 'select $2::uuid', 1],
        ['a quoted name', 'select $1::"uuid"', 1],
        ['a schema-qualified name', 'select $1::public.text', 1],
        ['a schema named as a type is', 'select $1::text.kind', 1],
        ['a quoted type of such a schema', 'select $1::text."kind"', 1],
        ['a type it does not know', 'select $1::citext', 1],
        ['a longer name', 'select $1::text_id', 1],
        ['a name with a dollar in it', 'select $1::text$', 1],
        ['two words', 'select $1::double precision', 1],
        ['a zone', 'select $1::timestamp with time zone', 1],
        ['char, which Postgres names bpchar', 'select $1::char(3)', 1],
        ['an array by its keyword', 'select $1::int array', 1],
        ['a slice', 'select $1::text[1:2]', 1],
        ['a length it cannot read', 'select $1::numeric(3,-2)[]', 1],
        ['a parenthesized parameter', 'select ($1)::uuid', 1],
        ['a cast of an expression', 'select cast($1 || $2::text as text)', 2],
        ['a function whose name ends in cast', 'select broadcast($1 as uuid)', 1],
        ['a function called cast of a schema', 'select app.cast($1 as uuid)', 1],
        ['a function’s argument', 'select f($1, $2::text)', 2],
        ['a cast with nothing after it', 'select $1::', 1],
    ])('leaves %s to be asked', (_, sql, count) => {
        expect(statedTypes(sql, count)).toBeNull()
    })

    it('takes no longer than its text on one made to slow it', () => {
        const started = Date.now()
        for (const text of [
            ' '.repeat(60_000),
            '('.repeat(60_000),
            '$1::text'.repeat(7_500),
            '$1::text ( '.repeat(5_000),
        ]) {
            statedTypes(`select $1::text${text}$1${text}`, 1)
        }
        expect(Date.now() - started).toBeLessThan(2_000)
    })
})
