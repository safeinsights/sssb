'use client'

import { useLayoutEffect, useState, useSyncExternalStore } from 'react'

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
 *
 * Not kept: what was typed into a `<textarea>` the server had already filled, which React resets as it hydrates it.
 */
export function KeepTypedText(): null {
    // The server's snapshot on a page being hydrated, the client's on one mounted later, where nothing was missed. What
    // the first render saw is kept, since the next one sees the client's on both.
    const [hydrating] = useState(useSyncExternalStore(subscribeToNothing, onClient, onServer))
    // A layout effect of the provider's last child: after every field of the same hydration, before any render it causes.
    useLayoutEffect(() => (hydrating ? keepTypedText(document) : undefined), [hydrating])
    return null
}

const subscribeToNothing = () => () => {}
const onClient = () => false
const onServer = () => true

type Field = HTMLInputElement | HTMLTextAreaElement

const NOT_TYPED = ['hidden', 'checkbox', 'radio', 'file', 'submit', 'button', 'reset', 'image', 'range', 'color']
const FIELDS = `input${NOT_TYPED.map((type) => `:not([type="${type}"])`).join('')}:not([readonly]), textarea:not([readonly])`

/** How long a part of the page that hydrates after the rest (a Suspense boundary's) is waited for. */
const WAIT_MS = 10_000

/** How often a form that did not hear is told again: other listeners on the page hear each of these events. */
const RETRY_MS = 250

/** The fields done with, so that no second provider, and no second run of the effect, tells a form twice. */
const judged = new WeakSet<Field>()

/**
 * React keeps a field's last known value by defining `value` on the element itself as it hydrates or makes it, and takes
 * an `input` event for a change only where the two differ. Until then the element has only its prototype's.
 */
const tracked = (field: Field) => Object.hasOwn(field, 'value')

/**
 * Whether the field holds something other than what the server sent. Not a comparison with `defaultValue`: a browser
 * cleans a value to fit its field (an address's spaces, a textarea's `\r\n`, a date that is no date), so the two differ
 * in a field nobody touched. A new field of the same kind, given the same, says what an untouched one holds.
 */
function touched(field: Field): boolean {
    const untouched = field.ownerDocument.createElement(field.localName) as Field
    if (untouched instanceof HTMLInputElement && field instanceof HTMLInputElement) {
        untouched.type = field.type
        // The one attribute that changes the cleaning: each of several addresses loses its own spaces.
        untouched.multiple = field.multiple
    }
    untouched.defaultValue = field.defaultValue
    return field.value !== untouched.value
}

/**
 * React's own record of the field's value, which it brings up to date as it hears an `input` event and before it calls
 * the field's `onChange`. It does not document this; undefined is what a React without one answers.
 */
const recorded = (field: Field & { _valueTracker?: { getValue?: () => string } | null }) =>
    field._valueTracker?.getValue?.()

/** Returns what stops the waiting. */
function keepTypedText(root: Document): () => void {
    const until = Date.now() + WAIT_MS
    /** The fields the server sent: those here at the first pass, and any met before React had taken it on. */
    const fromServer = new Set<Field>(root.querySelectorAll<Field>(FIELDS))
    const lastTold = new Map<Field, number>()
    let frame = 0
    const pass = () => {
        // Until the document has arrived whole, more of the server's fields may come.
        let waiting = root.readyState === 'loading'
        for (const field of root.querySelectorAll<Field>(FIELDS)) {
            if (judged.has(field)) continue
            if (!tracked(field)) {
                fromServer.add(field)
                waiting = true
                continue
            }
            const last = lastTold.get(field)
            if (last !== undefined && Date.now() - last < RETRY_MS) {
                waiting = true
                continue
            }
            // Judged once React has its text, or there is none to give it: until then it is told again.
            if (!fromServer.has(field) || !touched(field) || replay(field)) judged.add(field)
            else {
                lastTold.set(field, Date.now())
                waiting = true
            }
        }
        if (waiting && Date.now() < until) frame = requestAnimationFrame(pass)
    }
    pass()
    return () => cancelAnimationFrame(frame)
}

/**
 * Has React see `field`'s text arrive: its record of the value set back to the server's, then the text and its event.
 * False when React did not take it, which is so while the part of the page around the field is still waiting for
 * something: it drops the event, and a later try sends the event alone, since the person may be typing.
 * Without a record to ask, it answers true, so that no form is ever told again and again.
 */
function replay(field: Field): boolean {
    const typed = field.value
    const { selectionStart, selectionEnd } = field
    const record = recorded(field)
    const known = record === undefined || record === typed
    if (known) {
        const { prototype } = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement
        field.value = field.defaultValue
        Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, typed)
    }
    field.dispatchEvent(new Event('input', { bubbles: true }))
    const taken = recorded(field) === undefined || recorded(field) === field.value
    // Each write of a value moves the caret to its end, and React writes the field again as it renders the change, which
    // it does before a microtask runs. A type with no selection (an email address's) has none to put back.
    if ((known || taken) && field.ownerDocument.activeElement === field && selectionStart !== null) {
        queueMicrotask(() => {
            if (field.value === typed) field.setSelectionRange(selectionStart, selectionEnd)
        })
    }
    return taken
}
