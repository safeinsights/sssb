import { describe, expect, it } from 'vitest'
import { icuSignature, overrideProblems, parityProblems } from './i18n'

/** `i18n-parity` compares what a translation must keep: its arguments, each argument's type, and its tags. */

describe('icuSignature', () => {
    it("reads a plural or select branch's text as text, not as an argument", () => {
        expect(icuSignature('{count, plural, one {item} other {items}}')).toEqual(
            icuSignature('{count, plural, one {elemento} other {elementos}}'),
        )
        expect(icuSignature('{role, select, admin {Administrator} other {Member}}')).toEqual(['role:select'])
        expect(icuSignature('{n, plural, =0 {No tickets} other {# tickets}}')).toEqual(['n:plural'])
    })

    it('reads an argument nested inside a branch, a type, and a tag', () => {
        expect(icuSignature('{n, plural, one {{name} has one} other {{name} has #}}')).toEqual([
            'n:plural',
            'name:argument',
        ])
        expect(icuSignature('{n, number} on {d, date, short}')).toEqual(['d:date', 'n:number'])
        expect(icuSignature('Read <b>this</b>')).toEqual(['<b>'])
    })

    it('does not count a quoted literal as an argument', () => {
        expect(icuSignature("Type '{name}' here")).toEqual([])
    })
})

describe('parityProblems', () => {
    const check = (en: string, es: string) => parityProblems({ m: en }, { m: es })

    it('passes a correct translation of a plural and of a select', () => {
        expect(
            check('{count, plural, one {item} other {items}}', '{count, plural, one {elemento} other {elementos}}'),
        ).toEqual([])
        expect(
            check(
                '{role, select, admin {Administrator} other {Member}}',
                '{role, select, admin {Administrador} other {Miembro}}',
            ),
        ).toEqual([])
    })

    it('fails a renamed argument, one dropped from its branches, a changed type and a dropped tag', () => {
        expect(check('Hi {name}', 'Hola {nombre}')).not.toEqual([])
        expect(
            check('{n, plural, one {{name}: one} other {{name}: #}}', '{n, plural, one {uno} other {#}}'),
        ).not.toEqual([])
        expect(check('{n, number}', '{n, date}')).not.toEqual([])
        expect(check('Read <b>this</b>', 'Lee esto')).not.toEqual([])
    })

    it('fails a message that parses on one side only, naming that side, and a key on one side only', () => {
        expect(check('Hi {name}', 'Hola {name')).toEqual([expect.stringMatching(/^m: es does not parse as ICU/)])
        expect(check('Press <Enter> to send', 'Pulsa Intro para enviar')).toEqual([
            expect.stringMatching(/^m: en does not parse as ICU/),
        ])
        expect(parityProblems({ a: 'x' }, { b: 'x' })).not.toEqual([])
    })

    it.each([
        ['See <a href="https://x">docs</a>', 'Ver <a href="https://x">documentación</a>'],
        ['<user@example.com>', '<user@example.com>'],
        ['{ "a": 1 }', '{ "a": 1 }'],
        ['Use {{name}} in templates', 'Usa {{name}} en plantillas'],
        ['function() {}', 'function() {}'],
    ])('passes a raw value (for t.raw) that parses on neither side: %j', (en, es) => {
        expect(check(en, es)).toEqual([])
    })

    it('still holds a raw pair to the same {placeholder} names', () => {
        expect(check('Use {{name}} in templates', 'Usa {{nombre}} en plantillas')).not.toEqual([])
    })
})

describe('overrideProblems', () => {
    const framework = {
        en: {
            auth: {
                greet: 'Hello {name}',
                count: '{n, plural, one {# item} other {# items}}',
                rich: 'Read <b>this</b>',
            },
        },
        es: {
            auth: { greet: 'Hola {name}', count: '{n, plural, one {# cosa} other {# cosas}}', rich: 'Lee <b>esto</b>' },
        },
    }
    const check = (en: Record<string, unknown>, es: Record<string, unknown>) =>
        overrideProblems(framework, { en: { auth: en }, es: { auth: es } } as never)

    it('passes an override in every locale that uses what the framework passes, or less', () => {
        expect(check({ greet: 'Welcome' }, { greet: 'Bienvenido' })).toEqual([])
        expect(check({ greet: 'Hi, {name}' }, { greet: 'Hola, {name}' })).toEqual([])
        expect(check({ count: '{n, plural, one {# thing} other {# things}}' }, { count: '{n} cosas' })).toEqual([])
        expect(check({ rich: 'See <b>here</b>' }, { rich: 'Mira aquí' })).toEqual([])
        // Another format over the same kind of value, and a select over anything.
        expect(check({ count: '{n, number} items' }, { count: '{n, selectordinal, other {#}}' })).toEqual([])
        expect(check({ greet: '{name, select, Pat {Hi Pat} other {Hi}}' }, { greet: 'Hola' })).toEqual([])
    })

    it('fails a key segment holding a dot, which next-intl never finds', () => {
        expect(overrideProblems(framework, { en: { auth: { 'x.y': 'Hi' } }, es: { auth: { 'x.y': 'Hola' } } })).toEqual(
            ['auth.x.y: a key segment holds a dot, which next-intl never finds'],
        )
    })

    it("ignores the app's own namespaces", () => {
        expect(overrideProblems(framework, { en: { welcome: { x: '{y}' } }, es: {} })).toEqual([])
    })

    it('fails an override of a message the framework does not have', () => {
        expect(check({ gret: 'Hi' }, { gret: 'Hola' })).toEqual([
            "en auth.gret: the framework's catalog has no such message to override",
            "es auth.gret: the framework's catalog has no such message to override",
        ])
        expect(check({ greet: { nested: 'Hi' } }, { greet: { nested: 'Hola' } })).toHaveLength(2)
    })

    it('fails a value that is neither a message nor a group of messages', () => {
        const bad = {
            en: { auth: { greet: {}, count: 5 }, shell: {} },
            es: { auth: { greet: {}, count: 5 }, shell: {} },
        }
        expect(overrideProblems(framework, bad as never)).toEqual([
            'auth.greet: is neither a message nor a group of messages',
            'auth.count: is neither a message nor a group of messages',
        ])
    })

    it('fails an override in one locale only', () => {
        expect(check({ greet: 'Hi' }, {})).toEqual(['auth.greet: overridden in some locales, not in es'])
    })

    it('fails an argument or tag the framework does not pass, or a type it does not format', () => {
        expect(check({ greet: 'Hi {who}' }, { greet: 'Hola {name}' })).toEqual([
            'en auth.greet: [who:argument] is not passed by the framework',
        ])
        expect(check({ rich: 'See <i>here</i>' }, { rich: 'Lee <b>esto</b>' })).toEqual([
            'en auth.rich: [<i>] is not passed by the framework',
        ])
        expect(check({ greet: '{name, plural, other {x}}' }, { greet: 'Hola {name}' })).toEqual([
            'en auth.greet: [name:plural] is not passed by the framework',
        ])
        const dated = { en: { auth: { when: 'On {d, date}' } }, es: { auth: { when: 'El {d, date}' } } }
        expect(
            overrideProblems(dated, { en: { auth: { when: 'On {d}' } }, es: { auth: { when: 'El {d, time}' } } }),
        ).toEqual(['en auth.when: [d:argument] is not passed by the framework'])
        expect(check({ count: '{n, date}' }, { count: '{n}' })).toEqual([
            'en auth.count: [n:date] is not passed by the framework',
        ])
    })
})
