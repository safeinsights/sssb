// @vitest-environment node
import { createElement, type ReactElement } from 'react'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { EmailMessage, EmailPort } from '../ports/email'
import { makeTestTmpDir } from '../testing/tmp-dir'

/**
 * A subject composed from data may hold a line break (an org named on two lines): sendTemplate turns each run of them
 * into one space and the message is sent, while the port itself still refuses such a subject from a direct caller.
 */
const tmp = makeTestTmpDir('app-email-send-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

describe('sendTemplate', () => {
    test('sends a subject with line breaks, each run of them made one space', async () => {
        const { sendTemplate } = await import('./send')
        const { fakeEmail, listCaughtEmails } = await import('../adapters/fake/email')
        await sendTemplate(fakeEmail, {
            to: 'invitee@example.test',
            subject: 'Join Harbor\r\n\r\nDepot\nnow',
            template: createElement('p', null, 'hello'),
        })
        expect(listCaughtEmails().map((m) => m.subject)).toEqual(['Join Harbor Depot now'])
    })

    test('the port still refuses that subject from a direct caller', async () => {
        const { fakeEmail } = await import('../adapters/fake/email')
        const message = { to: 'invitee@example.test', subject: 'Join Harbor\nDepot', html: '<p>h</p>', text: 'h' }
        await expect(fakeEmail.send(message)).rejects.toThrow('`subject` must not contain a line break')
    })
})

/**
 * The plain-text part is html-to-text's reading of the template's rendered HTML (safeinsights/sssb#1217: its parser
 * stack is slow or overflows on deeply nested documents). What a person typed reaches a template as React text or an
 * attribute value, so it is escaped: it adds no element, whatever it holds. An app's own `html` is never read back.
 */
describe('typed text in an email', () => {
    const typed = `${'<div><ul><li>'.repeat(2000)}</p></body><a href="https://evil.example">x</a><!--`

    const templates: [string, (text: string) => Promise<ReactElement>][] = [
        [
            'invitation',
            async (text) => {
                const { InviteEmail } = await import('./templates/invite-email')
                const labels = { preview: text, heading: text, body: text, button: text, linkFallback: text }
                return InviteEmail({ labels, acceptUrl: `https://app.example/accept?t=${text}` })
            },
        ],
        [
            'notification',
            async (text) => {
                const { NotificationEmail } = await import('./templates/notification-email')
                return NotificationEmail({
                    labels: { preview: text, heading: text, body: text, footer: text },
                    action: { href: `https://app.example/open?t=${text}`, label: text },
                })
            },
        ],
        [
            'digest',
            async (text) => {
                const { DigestEmail } = await import('./templates/digest-email')
                const labels = {
                    preview: text,
                    heading: text,
                    intro: text,
                    countLine: text,
                    recentHeading: text,
                    emptyLine: text,
                    footer: text,
                }
                return DigestEmail({ labels, recentTitles: [text, text] })
            },
        ],
    ]

    async function sent(template: ReactElement, html?: string) {
        const { sendTemplate } = await import('./send')
        const messages: EmailMessage[] = []
        const port: EmailPort = { send: async (message) => void messages.push(message) }
        await sendTemplate(port, {
            to: 'invitee@example.test',
            subject: 's',
            template,
            ...(html !== undefined && { html }),
        })
        return messages[0]!
    }

    const tags = (html: string) => html.match(/<\/?[a-z][a-z0-9]*/gi)

    test.each(templates)('adds no element to the %s email', async (_name, template) => {
        // As long as the markup: react-email's `Preview` pads a short preview with an element of its own.
        const plain = await sent(await template('x'.repeat(typed.length)))
        const hostile = await sent(await template(typed))
        expect(tags(hostile.html)).toEqual(tags(plain.html))
        // Read back as text, so the markup is there to see rather than parsed away.
        expect(hostile.text).toContain('<div><ul><li>')
    })

    test('the plain-text part is read from the template, never from the html a caller supplies', async () => {
        const message = await sent(createElement('p', null, 'from the template'), '<div>'.repeat(20_000))
        expect(message.text).toBe('from the template')
    })
})
