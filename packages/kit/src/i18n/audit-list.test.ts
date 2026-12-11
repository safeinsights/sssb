import { createTranslator } from 'next-intl'
import { describe, expect, test } from 'vitest'
import enFramework from './messages/en.json'
import esFramework from './messages/es.json'
import type { MessageTree } from './messages'
import type { AuditTranslator } from '../core/audit'
import {
    FRAMEWORK_AUDIT_GROUPS,
    auditGroupLabelKey,
    auditGroupsOf,
    auditWireActorLabel,
    resolveAuditSearch,
} from '../core/audit-list'

// The audit list's framework copy (safeinsights/sssb#473), through next-intl's own translator. Here rather than beside
// the module, since a test in `core` may not import next-intl.

const NOT_PLAIN = /[{}]|<\/?[A-Za-z][\w-]*\s*\/?>/

function at(tree: MessageTree, key: string): unknown {
    return key
        .split('.')
        .reduce<unknown>(
            (node, part) => (typeof node === 'object' && node !== null ? (node as MessageTree)[part] : undefined),
            tree,
        )
}

describe("the audit list's framework copy", () => {
    test.each([
        ['en', enFramework],
        ['es', esFramework],
    ])('labels every SSSB group, and a machine, as plain text in %s', (_, catalog) => {
        const keys = [...auditGroupsOf(undefined).map(auditGroupLabelKey), 'auditList.actor.machine']
        expect(keys).toHaveLength(Object.keys(FRAMEWORK_AUDIT_GROUPS).length + 1)
        for (const key of keys) {
            const label = at(catalog as MessageTree, key)
            expect(typeof label === 'string' && label.trim() !== '' && !NOT_PLAIN.test(label), key).toBe(true)
        }
    })

    test('names each kind of actor on the wire, and a machine without its id', () => {
        const t: AuditTranslator = createTranslator({ locale: 'en', messages: enFramework as MessageTree })
        expect(auditWireActorLabel(t, { kind: 'person', label: 'Ada' })).toBe('Ada')
        expect(auditWireActorLabel(t, { kind: 'person', label: null })).toBe('Someone')
        expect(auditWireActorLabel(t, { kind: 'erased' })).toBe('An erased person')
        expect(auditWireActorLabel(t, { kind: 'system', name: 'scheduler' })).toBe('The scheduler')
        expect(auditWireActorLabel(t, { kind: 'machine' })).toBe('A service credential')
    })
})

// The search the server and the static demo's twin share: lists of values, never the term.
describe('resolveAuditSearch', () => {
    const t: AuditTranslator = createTranslator({
        locale: 'en',
        messages: { ...(enFramework as MessageTree), auditActions: { docket: { created: 'filed a docket' } } },
    })
    const groups = auditGroupsOf(undefined)
    const people = [
        { id: 'fixture-lead', label: 'Ada Keeper' },
        { id: 'erased:abc', label: 'Ada Gone' },
    ]
    const search = (term: string) => resolveAuditSearch(term, t, 'en', groups, people)

    test('finds an app verb by its label, a person by the shown name, and a writer by its label', () => {
        expect(search('filed a')?.verbs).toEqual(['docket.created'])
        expect(search('keeper')?.actorIds).toEqual(['fixture-lead'])
        expect(search('scheduler')?.actorIds).toEqual(['system:scheduler'])
    })

    test('never offers an id holding a colon from the people it is given, and refuses a term of accents alone', () => {
        expect(search('gone')?.actorIds).toEqual([])
        expect(search('\u0301\u0301')).toBeNull()
    })
})
