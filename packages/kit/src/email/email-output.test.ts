// @vitest-environment node
import { createElement as h, type ReactElement } from 'react'
import { describe, expect, it } from 'vitest'
import type { EmailMessage } from '../ports/email'
import { sendTemplate } from './send'
import { DigestEmail } from './templates/digest-email'
import { InviteEmail } from './templates/invite-email'
import { NotificationEmail } from './templates/notification-email'

/**
 * Exactly what each email is, both parts. The snapshots were recorded over `@react-email/components` and
 * `@react-email/render`, before the kit's own frame and plain text took their place (safeinsights/sssb#1217). All that
 * changed then is where React puts its `<!--body-->` marker, a comment. Update one only for a change meant to reach a
 * recipient.
 */
async function sent(template: ReactElement) {
    const messages: EmailMessage[] = []
    await sendTemplate(
        { send: async (message) => void messages.push(message) },
        { to: 'a@example.test', subject: 's', template },
    )
    const { html, text } = messages[0]!
    // What is not ASCII is written as its code, since the preview's padding is invisible characters.
    const visible = (value: string) =>
        value.replace(/[^\n -~]+/g, (run) => {
            const codes = [...run].map((c) => c.codePointAt(0)!.toString(16))
            const unit = codes.slice(0, 7).join(' ')
            return codes.length > 20 ? `[${unit} ... ${codes.length}]` : `[${codes.join(' ')}]`
        })
    return { html: visible(html), text: visible(text) }
}

const url = 'https://app.example/en/accept?invite=a&b=2'

describe('the emails, as a recipient gets them', () => {
    it('the invitation', async () => {
        const labels = {
            preview: 'You have been invited to Harbor & Depot',
            heading: "You're invited to Harbor & Depot",
            body: 'Ada <Keeper> invited you to   join.\nSee you there.',
            button: 'Accept invitation',
            linkFallback: 'Or open this link:',
        }
        expect(await sent(InviteEmail({ labels, acceptUrl: url }))).toMatchInlineSnapshot(`
          {
            "html": "<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html dir="ltr" lang="en"><head><meta content="text/html; charset=UTF-8" http-equiv="Content-Type"/><meta name="x-apple-disable-message-reformatting"/></head><body style="background-color:#f4f4f5"><!--$--><!--html--><!--head--><!--body--><div style="display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0" data-skip-in-text="true">You have been invited to Harbor &amp; Depot<div>[a0 200c 200b 200d 200e 200f feff ... 777]</div></div><table border="0" width="100%" cellPadding="0" cellSpacing="0" role="presentation" align="center"><tbody><tr><td style="background-color:#f4f4f5;font-family:sans-serif"><table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation" style="max-width:37.5em;background-color:#ffffff;border-radius:8px;margin:40px auto;padding:24px"><tbody><tr style="width:100%"><td><h2>You&#x27;re invited to Harbor &amp; Depot</h2><table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation"><tbody><tr><td><p style="font-size:14px;line-height:24px;margin-top:16px;margin-bottom:16px">Ada &lt;Keeper&gt; invited you to   join.
          See you there.</p><table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation" style="text-align:center;margin:24px 0"><tbody><tr><td><a href="https://app.example/en/accept?invite=a&amp;b=2" style="line-height:100%;text-decoration:none;display:inline-block;max-width:100%;mso-padding-alt:0px;background-color:#087f5b;color:#fff;border-radius:4px;padding:12px 24px;padding-top:12px;padding-right:24px;padding-bottom:12px;padding-left:24px" target="_blank"><span><!--[if mso]><i style="mso-font-width:400%;mso-text-raise:18" hidden>&#8202;&#8202;&#8202;</i><![endif]--></span><span style="max-width:100%;display:inline-block;line-height:120%;mso-padding-alt:0px;mso-text-raise:9px">Accept invitation</span><span><!--[if mso]><i style="mso-font-width:400%" hidden>&#8202;&#8202;&#8202;&#8203;</i><![endif]--></span></a></td></tr></tbody></table><p style="font-size:12px;line-height:24px;color:#666666;margin-top:16px;margin-bottom:16px">Or open this link: <!-- -->https://app.example/en/accept?invite=a&amp;b=2</p></td></tr></tbody></table></td></tr></tbody></table></td></tr></tbody></table><!--/$--></body></html>",
            "text": "YOU'RE INVITED TO HARBOR & DEPOT

          Ada <Keeper> invited you to join. See you there.

          Accept invitation https://app.example/en/accept?invite=a&b=2

          Or open this link: https://app.example/en/accept?invite=a&b=2",
          }
        `)
    })

    it('a notification, without a link and with one', async () => {
        const labels = { preview: 'p'.repeat(200), heading: 'Título: año', body: '"Quoted" body', footer: 'Footer' }
        expect(await sent(NotificationEmail({ labels }))).toMatchInlineSnapshot(`
          {
            "html": "<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html dir="ltr" lang="en"><head><meta content="text/html; charset=UTF-8" http-equiv="Content-Type"/><meta name="x-apple-disable-message-reformatting"/></head><body style="background-color:#f4f4f5"><!--$--><!--html--><!--head--><!--body--><div style="display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0" data-skip-in-text="true">pppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppp</div><table border="0" width="100%" cellPadding="0" cellSpacing="0" role="presentation" align="center"><tbody><tr><td style="background-color:#f4f4f5;font-family:sans-serif"><table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation" style="max-width:37.5em;background-color:#ffffff;border-radius:8px;margin:40px auto;padding:24px"><tbody><tr style="width:100%"><td><h2>T[ed]tulo: a[f1]o</h2><table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation"><tbody><tr><td><p style="font-size:14px;line-height:24px;margin-top:16px;margin-bottom:16px">&quot;Quoted&quot; body</p><p style="font-size:12px;line-height:24px;color:#666666;margin-top:16px;margin-bottom:16px">Footer</p></td></tr></tbody></table></td></tr></tbody></table></td></tr></tbody></table><!--/$--></body></html>",
            "text": "T[cd]TULO: A[d1]O

          "Quoted" body

          Footer",
          }
        `)
        expect(await sent(NotificationEmail({ labels: { ...labels, body: '' }, action: { href: url, label: url } })))
            .toMatchInlineSnapshot(`
              {
                "html": "<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html dir="ltr" lang="en"><head><meta content="text/html; charset=UTF-8" http-equiv="Content-Type"/><meta name="x-apple-disable-message-reformatting"/></head><body style="background-color:#f4f4f5"><!--$--><!--html--><!--head--><!--body--><div style="display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0" data-skip-in-text="true">pppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppp</div><table border="0" width="100%" cellPadding="0" cellSpacing="0" role="presentation" align="center"><tbody><tr><td style="background-color:#f4f4f5;font-family:sans-serif"><table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation" style="max-width:37.5em;background-color:#ffffff;border-radius:8px;margin:40px auto;padding:24px"><tbody><tr style="width:100%"><td><h2>T[ed]tulo: a[f1]o</h2><table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation"><tbody><tr><td><p style="font-size:14px;line-height:24px;margin-top:16px;margin-bottom:16px"></p><table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation" style="text-align:center;margin:24px 0"><tbody><tr><td><a href="https://app.example/en/accept?invite=a&amp;b=2" style="line-height:100%;text-decoration:none;display:inline-block;max-width:100%;mso-padding-alt:0px;background-color:#087f5b;color:#fff;border-radius:4px;padding:12px 24px;padding-top:12px;padding-right:24px;padding-bottom:12px;padding-left:24px" target="_blank"><span><!--[if mso]><i style="mso-font-width:400%;mso-text-raise:18" hidden>&#8202;&#8202;&#8202;</i><![endif]--></span><span style="max-width:100%;display:inline-block;line-height:120%;mso-padding-alt:0px;mso-text-raise:9px">https://app.example/en/accept?invite=a&amp;b=2</span><span><!--[if mso]><i style="mso-font-width:400%" hidden>&#8202;&#8202;&#8202;&#8203;</i><![endif]--></span></a></td></tr></tbody></table><p style="font-size:12px;line-height:24px;color:#666666;margin-top:16px;margin-bottom:16px">Footer</p></td></tr></tbody></table></td></tr></tbody></table></td></tr></tbody></table><!--/$--></body></html>",
                "text": "T[cd]TULO: A[d1]O

              https://app.example/en/accept?invite=a&b=2

              Footer",
              }
            `)
    })

    it('the digest, with items and with none', async () => {
        const labels = {
            preview: '',
            heading: 'Digest',
            intro: 'Hello.',
            countLine: '3 open.',
            recentHeading: 'Recent',
            emptyLine: 'Nothing yet.',
            footer: 'Footer',
        }
        expect(await sent(DigestEmail({ labels, recentTitles: ['One', 'Two <b>', 'One'] }))).toMatchInlineSnapshot(`
          {
            "html": "<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html dir="ltr" lang="en"><head><meta content="text/html; charset=UTF-8" http-equiv="Content-Type"/><meta name="x-apple-disable-message-reformatting"/></head><body style="background-color:#f4f4f5"><!--$--><!--html--><!--head--><!--body--><div style="display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0" data-skip-in-text="true"><div>[a0 200c 200b 200d 200e 200f feff ... 1050]</div></div><table border="0" width="100%" cellPadding="0" cellSpacing="0" role="presentation" align="center"><tbody><tr><td style="background-color:#f4f4f5;font-family:sans-serif"><table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation" style="max-width:37.5em;background-color:#ffffff;border-radius:8px;margin:40px auto;padding:24px"><tbody><tr style="width:100%"><td><h2>Digest</h2><table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation"><tbody><tr><td><p style="font-size:14px;line-height:24px;margin-top:16px;margin-bottom:16px">Hello.</p><p style="font-size:14px;line-height:24px;font-weight:600;margin-top:16px;margin-bottom:16px">3 open.</p><table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation"><tbody><tr><td><p style="font-size:14px;line-height:24px;font-weight:600;margin-bottom:4px;margin-top:16px">Recent</p><p style="font-size:14px;line-height:24px;margin:2px 0;color:#333333;margin-top:2px;margin-right:0;margin-bottom:2px;margin-left:0">[2022] One</p><p style="font-size:14px;line-height:24px;margin:2px 0;color:#333333;margin-top:2px;margin-right:0;margin-bottom:2px;margin-left:0">[2022] Two &lt;b&gt;</p><p style="font-size:14px;line-height:24px;margin:2px 0;color:#333333;margin-top:2px;margin-right:0;margin-bottom:2px;margin-left:0">[2022] One</p></td></tr></tbody></table><p style="font-size:12px;line-height:24px;color:#666666;margin-top:16px;margin-bottom:16px">Footer</p></td></tr></tbody></table></td></tr></tbody></table></td></tr></tbody></table><!--/$--></body></html>",
            "text": "DIGEST

          Hello.

          3 open.

          Recent

          [2022] One

          [2022] Two <b>

          [2022] One

          Footer",
          }
        `)
        expect(await sent(DigestEmail({ labels, recentTitles: [] }))).toMatchInlineSnapshot(`
          {
            "html": "<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html dir="ltr" lang="en"><head><meta content="text/html; charset=UTF-8" http-equiv="Content-Type"/><meta name="x-apple-disable-message-reformatting"/></head><body style="background-color:#f4f4f5"><!--$--><!--html--><!--head--><!--body--><div style="display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0" data-skip-in-text="true"><div>[a0 200c 200b 200d 200e 200f feff ... 1050]</div></div><table border="0" width="100%" cellPadding="0" cellSpacing="0" role="presentation" align="center"><tbody><tr><td style="background-color:#f4f4f5;font-family:sans-serif"><table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation" style="max-width:37.5em;background-color:#ffffff;border-radius:8px;margin:40px auto;padding:24px"><tbody><tr style="width:100%"><td><h2>Digest</h2><table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation"><tbody><tr><td><p style="font-size:14px;line-height:24px;margin-top:16px;margin-bottom:16px">Hello.</p><p style="font-size:14px;line-height:24px;font-weight:600;margin-top:16px;margin-bottom:16px">3 open.</p><p style="font-size:14px;line-height:24px;color:#666666;margin-top:16px;margin-bottom:16px">Nothing yet.</p><p style="font-size:12px;line-height:24px;color:#666666;margin-top:16px;margin-bottom:16px">Footer</p></td></tr></tbody></table></td></tr></tbody></table></td></tr></tbody></table><!--/$--></body></html>",
            "text": "DIGEST

          Hello.

          3 open.

          Nothing yet.

          Footer",
          }
        `)
    })

    // `sendTemplate` is published, so an app sends templates of its own through it.
    it('a template of an app of its own, over the elements an email uses', async () => {
        const template = h(
            'html',
            null,
            h('head', null, h('title', null, 'Title'), h('style', null, 'p > a { color: red }')),
            h(
                'body',
                null,
                h('h1', null, 'Heading ', h('a', { href: '/x' }, 'link')),
                h('p', null, 'One ', h('strong', null, 'two'), ', three.', h('br'), 'Next line ', 4),
                h(
                    'ul',
                    null,
                    h('li', null, 'a'),
                    h('li', null, 'b', h('ol', { start: 9 }, h('li', null, 'c'), h('li', null, 'd', h('br'), 'e'))),
                ),
                h('hr'),
                h('blockquote', null, h('p', null, 'Quote'), h('p', null, 'again')),
                h('pre', null, 'x  y\n  z'),
                h('img', { src: 'https://app.example/a.png', alt: 'Alt' }),
                h('div', { 'data-skip-in-text': true }, 'not in text'),
                h(
                    'div',
                    null,
                    h('a', { href: 'mailto:help@app.example' }, 'help@app.example'),
                    h('a', { href: '#top' }, ' Top'),
                ),
                h('table', null, h('tbody', null, h('tr', null, h('td', null, 'c1'), h('td', null, 'c2')))),
                h('p', { dangerouslySetInnerHTML: { __html: 'raw&nbsp;&copy; <i>x</i><!-- no -->&#8364;' } }),
            ),
        )
        expect(await sent(template)).toMatchInlineSnapshot(`
          {
            "html": "<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html><head><title>Title</title><style>p > a { color: red }</style></head><body><!--$--><!--html--><!--head--><!--body--><h1>Heading <a href="/x">link</a></h1><p>One <strong>two</strong>, three.<br/>Next line <!-- -->4</p><ul><li>a</li><li>b<ol start="9"><li>c</li><li>d<br/>e</li></ol></li></ul><hr/><blockquote><p>Quote</p><p>again</p></blockquote><pre>x  y
            z</pre><img src="https://app.example/a.png" alt="Alt"/><div data-skip-in-text="true">not in text</div><div><a href="mailto:help@app.example">help@app.example</a><a href="#top"> Top</a></div><table><tbody><tr><td>c1</td><td>c2</td></tr></tbody></table><p>raw&nbsp;&copy; <i>x</i><!-- no -->&#8364;</p><!--/$--></body></html>",
            "text": "HEADING LINK /x

          One two, three.
          Next line 4

           * a
           * b
             9.  c
             10. d
                 e

          ----------------------------------------

          > Quote
          > 
          > again

          x  y
            z

          help@app.example Top
          c1
          c2

          raw[a0 a9] x[20ac]",
          }
        `)
    })
})
