import type { CSSProperties, ReactNode } from 'react'
import type { EmailBrand } from './brand'

/*
 * Derived from react-email's components (https://github.com/resend/react-email), under this licence:
 *
 * Copyright 2024 Plus Five Five, Inc
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
 * rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
 * permit persons to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
 * Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
 * WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
 * COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */

/**
 * The frame and the few parts SSSB's email templates are made of: nested tables, which every mail client lays out alike,
 * with every style inline. `email-output.test.ts` holds the markup to what react-email's components made.
 */

/** Mail clients show a message's first text beside its subject, and this many characters of it at most. */
const PREVIEW_LENGTH = 150
/** Invisible characters that pad a short preview, so that a client does not go on into the message's own text. */
const PREVIEW_PADDING = '\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff'

/** The attributes of a table that only lays out. */
const LAYOUT = { width: '100%', border: 0, cellPadding: '0', cellSpacing: '0', role: 'presentation' } as const

/** A whole email: its preview line, its heading, and `children` under it, in a card on a grey page. */
export function EmailFrame({ preview, heading, children }: { preview: string; heading: string; children: ReactNode }) {
    const shown = preview.substring(0, PREVIEW_LENGTH)
    const card = { backgroundColor: '#ffffff', borderRadius: 8, margin: '40px auto', padding: 24 }
    return (
        <html dir="ltr" lang="en">
            {/* eslint-disable-next-line @next/next/no-head-element -- an email's document, never a page of Next's */}
            <head>
                <meta content="text/html; charset=UTF-8" httpEquiv="Content-Type" />
                <meta name="x-apple-disable-message-reformatting" />
            </head>
            <body style={{ backgroundColor: '#f4f4f5' }}>
                <div
                    style={{
                        display: 'none',
                        overflow: 'hidden',
                        lineHeight: '1px',
                        opacity: 0,
                        maxHeight: 0,
                        maxWidth: 0,
                    }}
                    data-skip-in-text
                >
                    {shown}
                    {shown.length < PREVIEW_LENGTH ? (
                        <div>{PREVIEW_PADDING.repeat(PREVIEW_LENGTH - shown.length)}</div>
                    ) : null}
                </div>
                <table border={0} width="100%" cellPadding="0" cellSpacing="0" role="presentation" align="center">
                    <tbody>
                        <tr>
                            <td style={{ backgroundColor: '#f4f4f5', fontFamily: 'sans-serif' }}>
                                <table align="center" {...LAYOUT} style={{ maxWidth: '37.5em', ...card }}>
                                    <tbody>
                                        <tr style={{ width: '100%' }}>
                                            <td>
                                                <h2>{heading}</h2>
                                                <EmailSection>{children}</EmailSection>
                                            </td>
                                        </tr>
                                    </tbody>
                                </table>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </body>
        </html>
    )
}

export function EmailSection({ children, style }: { children: ReactNode; style?: CSSProperties }) {
    return (
        <table align="center" {...LAYOUT} style={style}>
            <tbody>
                <tr>
                    <td>{children}</td>
                </tr>
            </tbody>
        </table>
    )
}

/** A paragraph. The margins are written one by one as well: Outlook reads no `margin` shorthand on one. */
export function EmailText({
    children,
    style,
    margins = { marginTop: '16px', marginBottom: '16px' },
}: {
    children: ReactNode
    style?: CSSProperties
    margins?: Pick<CSSProperties, 'marginTop' | 'marginRight' | 'marginBottom' | 'marginLeft'>
}) {
    return <p style={{ fontSize: '14px', lineHeight: '24px', ...style, ...margins }}>{children}</p>
}

/** Outlook for Windows ignores a link's padding: these comments, which it alone reads, are the space at each side. */
const OUTLOOK_BEFORE = `<!--[if mso]><i style="mso-font-width:400%;mso-text-raise:18" hidden>${'&#8202;'.repeat(3)}</i><![endif]-->`
const OUTLOOK_AFTER = `<!--[if mso]><i style="mso-font-width:400%" hidden>${'&#8202;'.repeat(3)}&#8203;</i><![endif]-->`

/** An email's one button, centred, in the deployment's theme (safeinsights/sssb#119), as the static demo's twin draws it. */
export function EmailButton({ href, brand, children }: { href: string; brand: EmailBrand; children: ReactNode }) {
    // React types no `mso-` property. These two are Outlook's names for the padding and for raising the text into it.
    const outlook = { msoPaddingAlt: '0px' } as CSSProperties
    const raised = { ...outlook, msoTextRaise: 9 } as CSSProperties
    return (
        <EmailSection style={{ textAlign: 'center', margin: '24px 0' }}>
            {/* eslint-disable-next-line react/jsx-no-target-blank -- a mail client opens it, and has no page to hand over */}
            <a
                href={href}
                style={{
                    lineHeight: '100%',
                    textDecoration: 'none',
                    display: 'inline-block',
                    maxWidth: '100%',
                    ...outlook,
                    backgroundColor: brand.fill,
                    color: brand.text,
                    borderRadius: brand.radius,
                    padding: '12px 24px',
                    paddingTop: 12,
                    paddingRight: 24,
                    paddingBottom: 12,
                    paddingLeft: 24,
                }}
                target="_blank"
            >
                <span dangerouslySetInnerHTML={{ __html: OUTLOOK_BEFORE }} />
                <span style={{ maxWidth: '100%', display: 'inline-block', lineHeight: '120%', ...raised }}>
                    {children}
                </span>
                <span dangerouslySetInnerHTML={{ __html: OUTLOOK_AFTER }} />
            </a>
        </EmailSection>
    )
}
