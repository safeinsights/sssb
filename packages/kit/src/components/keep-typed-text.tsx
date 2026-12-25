'use client'

import { useLayoutEffect } from 'react'

/**
 * Keeps what a person typed into the page's fields before React hydrated it (safeinsights/sssb#1214). `ThemeProvider`
 * renders it, so every app has it.
 *
 * React leaves such text in the field when it hydrates, but tells nobody: the form's state still holds what the server
 * rendered, its submit button stays off, and the next render of the field puts the old value back over what was typed.
 * So, as soon as a field is hydrated and before anything renders again, this gives React the change it missed: the
 * field's own `onChange` runs with the text, as if it had just been typed.
 *
 * Text fields only. A checkbox or a switch pressed early is left as it was, since its `onChange` often saves at once
 * and a browser may restore a pressed one by itself on a reload, which nobody asked to save again. What a browser
 * restores or fills into a text field before hydration is given to the form too, so the two agree.
 */
export function KeepTypedText(): null {
    // A layout effect of the provider's last child: after every field of the same hydration, before any render it causes.
    useLayoutEffect(() => keepTypedText(document), [])
    return null
}

type Field = HTMLInputElement | HTMLTextAreaElement

const NOT_TYPED = ['hidden', 'checkbox', 'radio', 'file', 'submit', 'button', 'reset', 'image', 'range', 'color']
const FIELDS = `input${NOT_TYPED.map((type) => `:not([type="${type}"])`).join('')}:not([readonly]), textarea:not([readonly])`

/** How long a part of the page that hydrates after the rest (a Suspense boundary's) is waited for. */
const WAIT_MS = 10_000

/**
 * React keeps a field's last known value by defining `value` on the element itself when it hydrates or makes it, and
 * takes an `input` event for a change only where the two differ. Until then the element has only its prototype's.
 */
const hydrated = (field: Field) => Object.hasOwn(field, 'value')

/** Returns what stops the waiting. */
function keepTypedText(root: Document): () => void {
    const until = Date.now() + WAIT_MS
    /** The fields the server sent: those here at the first pass, and any met before React had hydrated it. */
    const fromServer = new Set<Field>(root.querySelectorAll<Field>(FIELDS))
    const done = new Set<Field>()
    let frame = 0
    const pass = () => {
        let waiting = false
        for (const field of root.querySelectorAll<Field>(FIELDS)) {
            if (done.has(field)) continue
            if (!hydrated(field)) {
                fromServer.add(field)
                waiting = true
                continue
            }
            done.add(field)
            if (fromServer.has(field) && field.value !== field.defaultValue) replay(field)
        }
        if (waiting && Date.now() < until) frame = requestAnimationFrame(pass)
    }
    pass()
    return () => cancelAnimationFrame(frame)
}

/** Has React see `field`'s text arrive: its record of the value set back to the server's, then the text and its event. */
function replay(field: Field): void {
    const typed = field.value
    const { selectionStart, selectionEnd } = field
    const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    field.value = field.defaultValue
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, typed)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    // Each write of a value moves the caret to its end, and React writes the field again as it renders the change, which
    // it does before a microtask runs. A type with no selection (an email address's) has none to put back.
    if (field.ownerDocument.activeElement !== field || selectionStart === null) return
    queueMicrotask(() => {
        if (field.value === typed) field.setSelectionRange(selectionStart, selectionEnd)
    })
}
