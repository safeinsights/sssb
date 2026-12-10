import { createTranslator } from 'next-intl'
import { describe, expect, test } from 'vitest'
import enFramework from './messages/en.json'
import esFramework from './messages/es.json'
import type { MessageTree } from './messages'
import type { AuditTranslator } from '../core/audit'
import { FRAMEWORK_AUDIT_GROUPS, auditGroupLabelKey, auditGroupsOf, auditWireActorLabel } from '../core/audit-list'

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
