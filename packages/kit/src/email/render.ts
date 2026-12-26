import { createElement, Suspense, type ReactElement } from 'react'
import { toPlainText } from './plain-text'

/** What mail clients are given to lay an email out by: a transitional document, which keeps Outlook's web client out of
 *  its strict mode. */
const DOCTYPE =
    '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">'

/** The template's markup, whole: an `async` component in it is waited for, and one that throws rejects. */
async function markupOf(template: ReactElement): Promise<string> {
    // Loaded when an email is rendered, and by `import()`: Next refuses a server module that imports it by a declaration.
    const { renderToReadableStream } = await import('react-dom/server')
    let failure: { error: unknown } | undefined
    const stream = await renderToReadableStream(createElement(Suspense, null, template), {
        // One chunk, or a long email would be cut into parts that a script puts together.
        progressiveChunkSize: Number.POSITIVE_INFINITY,
        // React carries on past an error inside a `Suspense`, and an email with a hole in it must not be sent.
        onError: (error) => {
            failure ??= { error }
        },
    })
    await stream.allReady
    const markup = await new Response(stream).text()
    if (failure) throw failure.error
    // React adds a preload hint for each image, which is for a browser.
    return markup.replace(/<link rel="preload" as="image"[^>]*>/g, '')
}

/** An email's HTML part. */
export async function renderEmailHtml(template: ReactElement): Promise<string> {
    return DOCTYPE + (await markupOf(template)).replace('<!DOCTYPE html>', '')
}

/** An email's plain-text part, read from the same markup. */
export async function renderEmailText(template: ReactElement): Promise<string> {
    return toPlainText(await markupOf(template))
}
