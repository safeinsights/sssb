import type { ActorLogEntry } from './actor-runtime'

/**
 * The ACTOR-LOG BUS: how the entries an actor's shell logs (./actor-shell.tsx) reach a running tour's actor card
 * (`showActor`, safeinsights/sssb#522) on either host, so the card shows the log the actor really wrote, never a story
 * about it.
 *
 * - On a host that mounts an actor inline (the static demo), shell and card share a document: a published entry goes
 *   straight to the subscribers.
 * - On a host that mounts each actor in a same-origin frame (the server's actor pages), the shell also posts each
 *   entry to its parent, addressed to its own origin. The parent hears only a message from a frame of its own (a window
 *   whose parent is this one), of that same origin (never an opaque `null` one), whose data has exactly the bus's shape,
 *   every field a string.
 *
 * Internal: the shell publishes and the tour engine subscribes; nothing else needs it.
 */

const MESSAGE_TYPE = 'sssb-actor-log'

type ActorLogListener = (actor: string, entry: ActorLogEntry) => void

const listeners = new Set<ActorLogListener>()

function deliver(actor: string, entry: ActorLogEntry) {
    for (const listener of [...listeners]) listener(actor, entry)
}

/** Publish one entry an actor logged: to this document's subscribers, and to the parent document when in a frame. */
export function publishActorLog(actor: string, entry: ActorLogEntry) {
    deliver(actor, entry)
    if (typeof window === 'undefined' || window.parent === window) return
    try {
        window.parent.postMessage({ type: MESSAGE_TYPE, actor, entry }, window.location.origin)
    } catch {
        // An opaque origin (`null`) cannot be addressed: the parent hears nothing, and its card waits.
    }
}

function hasExactKeys(value: object, required: string[], optional: string[] = []): boolean {
    const keys = Object.keys(value)
    return (
        required.every((key) => keys.includes(key)) &&
        keys.every((key) => required.includes(key) || optional.includes(key))
    )
}

/** The longest field a message may carry: an actor's log line is short, and a card shows it whole. */
const MAX_FIELD = 500

/** A received field, cut to `MAX_FIELD`: a frame's message is never trusted for its size. */
const bounded = (text: string) => (text.length > MAX_FIELD ? text.slice(0, MAX_FIELD) : text)

/** The bus's message, or null for anything else: the exact shape, every field a string, each cut to its bound. */
function readMessage(data: unknown): { actor: string; entry: ActorLogEntry } | null {
    if (typeof data !== 'object' || data === null || !hasExactKeys(data, ['type', 'actor', 'entry'])) return null
    const message = data as { type: unknown; actor: unknown; entry: unknown }
    if (message.type !== MESSAGE_TYPE || typeof message.actor !== 'string') return null
    const entry = message.entry
    if (typeof entry !== 'object' || entry === null || !hasExactKeys(entry, ['at', 'line'], ['note'])) return null
    const { at, line, note } = entry as { at: unknown; line: unknown; note?: unknown }
    if (typeof at !== 'string' || typeof line !== 'string') return null
    if (note !== undefined && typeof note !== 'string') return null
    const kept = { at: bounded(at), line: bounded(line) }
    return { actor: bounded(message.actor), entry: note === undefined ? kept : { ...kept, note: bounded(note) } }
}

/** Whether a message came from a frame this window holds directly: never this window itself, nor anyone else's. */
function fromChildFrame(source: MessageEventSource | null): boolean {
    if (source === null || source === window || typeof source !== 'object' || !('parent' in source)) return false
    try {
        return source.parent === window
    } catch {
        return false
    }
}

/** Hear every entry an actor logs from now on, in this document or a same-origin frame. Returns the unsubscribe. */
export function subscribeActorLog(listener: ActorLogListener): () => void {
    listeners.add(listener)
    const onMessage = (event: MessageEvent) => {
        if (event.origin === 'null' || event.origin !== window.location.origin) return
        if (!fromChildFrame(event.source)) return
        const message = readMessage(event.data)
        if (message) listener(message.actor, message.entry)
    }
    window.addEventListener('message', onMessage)
    return () => {
        listeners.delete(listener)
        window.removeEventListener('message', onMessage)
    }
}
