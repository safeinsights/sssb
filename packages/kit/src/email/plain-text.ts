/**
 * The plain-text part of an email, read from the HTML React rendered for it. It writes what `html-to-text` wrote with
 * the options react-email gave it, for the elements an email uses, so taking that package's place changed no email
 * (safeinsights/sssb#1217; `email-output.test.ts`).
 *
 * It reads React's own output: every tag closed, every attribute quoted, everything typed escaped. Markup a template
 * sets with `dangerouslySetInnerHTML` is read by the same rules, so a tag it leaves open lasts until its parent closes.
 * It is no parser for HTML from anywhere else: it knows few named entities, and closes for a missing end tag only an
 * `li` or a `p`. It keeps its own stack, so depth cannot overflow the call stack.
 */

/** The blank lines an element asks for before and after it. An element not named here runs on in its line. */
const BREAKS: Record<string, readonly [before: number, after: number]> = {
    ...Object.fromEntries(['h1', 'h2', 'h3'].map((tag) => [tag, [3, 2]])),
    ...Object.fromEntries(['h4', 'h5', 'h6', 'p', 'pre', 'blockquote', 'table', 'hr'].map((tag) => [tag, [2, 2]])),
    ...Object.fromEntries(
        ['article', 'aside', 'div', 'footer', 'form', 'header', 'main', 'nav', 'section', 'td', 'th'].map((tag) => [
            tag,
            [1, 1],
        ]),
    ),
}
/** Elements whose content is no text of the email's. */
const SKIPPED = new Set(['head', 'script', 'style', 'title'])
/** Elements with no content. `img` among them, whose description would read as part of the sentence. */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'wbr'])

const ENTITIES: Record<string, string> = {
    ...{ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™' },
    ...{ hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»' },
    ...{ bull: '•', middot: '·', euro: '€', times: '×', zwnj: '\u200c', zwj: '\u200d', shy: '\u00ad' },
}

/** React writes five entities; the rest are for markup a template sets itself. One not known is left as it is. */
function decode(text: string): string {
    return text.replace(/&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([a-zA-Z]{2,8}));/g, (whole, dec, hex, name) => {
        if (name !== undefined) return Object.hasOwn(ENTITIES, name) ? ENTITIES[name]! : whole
        const code = dec !== undefined ? Number(dec) : Number.parseInt(hex, 16)
        const character = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        return character ? String.fromCodePoint(code) : whole
    })
}

/** Text being laid out: the page, a block element, or a list's item. */
interface Block {
    text: string
    before: number
    after: number
    /** The line breaks owed before whatever comes next. */
    owed: number
    /** Whether the next word starts a line, and whether white space came before it. */
    lineStart: boolean
    space: boolean
    /** Whether white space is kept, as in a `pre`. */
    kept: boolean
}

interface List {
    items: { prefix: string; block: Block }[]
    /** The next number of an `ol`; undefined for a `ul`. */
    next: number | undefined
    nested: boolean
}

interface Open {
    tag: string
    block?: Block
    list?: List
    /** Where a link goes, and the words written in it so far. */
    link?: { href: string; words: string }
}

const newBlock = (before: number, after: number, kept = false): Block => ({
    text: '',
    before,
    after,
    owed: 0,
    lineStart: true,
    space: false,
    kept,
})

/** Puts a finished block's text into the one around it. */
function append(into: Block, text: string, before: number, after: number): void {
    const breaks = Math.max(into.owed, before)
    if (into.text) into.text += '\n'.repeat(breaks) + text
    else {
        into.text = text
        into.before = breaks
    }
    into.owed = after
    into.lineStart = true
}

function writeWords(block: Block, text: string, onWord: (word: string) => string): void {
    if (block.kept) {
        block.text += text
        return
    }
    // The white space HTML collapses, and the zero-width space. A no-break space is a character like any other.
    const words = text.split(/[ \t\r\n\f\u200b]+/)
    for (const [index, word] of words.entries()) {
        // `split` gives an empty first word for white space at the start, and an empty last one for it at the end.
        if (index > 0) block.space = true
        if (!word) continue
        if (block.owed > 0) {
            block.text += '\n'.repeat(block.owed)
            block.owed = 0
            block.lineStart = true
        }
        if (block.space && !block.lineStart) block.text += ' '
        block.text += onWord(word)
        block.lineStart = false
        block.space = false
    }
}

const trimLines = (text: string) => {
    let start = 0
    let end = text.length
    while (text[start] === '\n') start++
    while (end > start && text[end - 1] === '\n') end--
    return text.slice(start, end)
}

/** The tag that starts at `at`: its name, whether it closes, its attributes as written, and where it ends. */
function tagAt(html: string, at: number) {
    let end = at + 1
    for (let quote = ''; end < html.length; end++) {
        const char = html[end]!
        if (quote) {
            if (char === quote) quote = ''
        } else if (char === '"' || char === "'") quote = char
        else if (char === '>') break
    }
    const inside = html.slice(at + 1, end)
    const closes = inside.startsWith('/')
    const name = /^[a-zA-Z][\w:-]*/.exec(closes ? inside.slice(1) : inside)?.[0] ?? ''
    return { tag: name.toLowerCase(), closes, attributes: closes ? '' : inside.slice(name.length), end: end + 1 }
}

/**
 * The attribute's value, the first of its name, as a browser takes it. They are read in order, so that what looks like
 * one inside another's value (a `title` that holds ` href='…'`) is never taken for it.
 */
function attribute(attributes: string, name: string): string | undefined {
    const each = /([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g
    for (const [, found, double, single, bare] of attributes.matchAll(each)) {
        if (found!.toLowerCase() === name) return decode(double ?? single ?? bare ?? '')
    }
    return undefined
}

export function toPlainText(html: string): string {
    const page = newBlock(0, 0)
    const stack: Open[] = []
    const blocks: Block[] = [page]
    const lists: List[] = []
    const links: NonNullable<Open['link']>[] = []
    let headings = 0
    /** How many of each element are open, so an end tag that closes nothing costs no walk over the stack. */
    const opened = new Map<string, number>()
    const count = (tag: string, by: number) => opened.set(tag, (opened.get(tag) ?? 0) + by)

    const block = () => blocks[blocks.length - 1]!
    const write = (text: string) =>
        writeWords(block(), text, (word) => {
            // Only whether they are the address matters, so no more are kept once they are longer than it.
            for (const link of links) if (link.words.length <= link.href.length) link.words += word
            return headings > 0 ? word.toUpperCase() : word
        })
    const writeAsIs = (text: string) => writeWords(block(), text, (word) => word)

    const open = (tag: string, attributes: string) => {
        const parent = stack[stack.length - 1]
        const entry: Open = { tag }
        if (tag === 'ul' || tag === 'ol') {
            const start = Number(attribute(attributes, 'start') ?? 1)
            entry.list = { items: [], next: tag === 'ol' ? start : undefined, nested: parent?.tag === 'li' }
            lists.push(entry.list)
        } else if (tag === 'li' && parent?.list) entry.block = newBlock(1, 1)
        else if (tag === 'a') {
            const href = (attribute(attributes, 'href') ?? '').replace(/^mailto:/, '')
            if (href && !href.startsWith('#')) {
                entry.link = { href, words: '' }
                links.push(entry.link)
            }
        } else if (Object.hasOwn(BREAKS, tag)) entry.block = newBlock(...BREAKS[tag]!, tag === 'pre')
        if (entry.block) blocks.push(entry.block)
        if (/^h[1-6]$/.test(tag)) headings++
        stack.push(entry)
        count(tag, 1)
    }

    const close = () => {
        const { tag, block: closed, list, link } = stack.pop()!
        count(tag, -1)
        if (/^h[1-6]$/.test(tag)) headings--
        if (link) {
            links.pop()
            if (!link.words) writeAsIs(link.href)
            else if (link.words !== link.href) writeAsIs(` ${link.href}`)
        }
        if (list) {
            lists.pop()
            const width = Math.max(...list.items.map((item) => item.prefix.length), 0)
            const whole = newBlock(0, 0)
            for (const { prefix, block: item } of list.items) {
                const text = prefix.padEnd(width) + item.text.replaceAll('\n', `\n${' '.repeat(width)}`)
                append(whole, text, item.before, Math.max(item.owed, 1))
            }
            // Before it, what its first item asks for.
            if (whole.text) append(block(), whole.text, whole.before, list.nested ? 1 : 2)
        }
        if (!closed) return
        blocks.pop()
        const around = stack[stack.length - 1]?.list
        if (tag === 'li' && around) {
            const prefix = around.next === undefined ? ' * ' : ` ${around.next++}. `
            around.items.push({ prefix: around.nested ? prefix.trimStart() : prefix, block: closed })
            return
        }
        const quoted = () => `> ${trimLines(closed.text).replaceAll('\n', '\n> ')}`
        const text = tag === 'blockquote' ? quoted() : closed.text
        append(block(), text, closed.before, Math.max(closed.owed, closed.after))
    }

    /** The end of the element a skipped tag opened, counting those of its own name inside it. */
    const endOf = (tag: string, from: number) => {
        let depth = 1
        let at = from
        while (depth > 0) {
            at = html.indexOf('<', at)
            if (at < 0) return html.length
            if (html.startsWith('<!--', at)) {
                const end = html.indexOf('-->', at)
                if (end < 0) return html.length
                at = end + 3
                continue
            }
            const next = tagAt(html, at)
            if (next.tag === tag) depth += next.closes ? -1 : 1
            at = next.end
        }
        return at
    }

    let at = 0
    while (at < html.length) {
        const next = html.indexOf('<', at)
        const text = html.slice(at, next < 0 ? undefined : next)
        // White space between a list's items belongs to none of them.
        if (text && (!stack[stack.length - 1]?.list || text.trim())) write(decode(text))
        if (next < 0) break
        if (html.startsWith('<!--', next)) {
            const end = html.indexOf('-->', next)
            at = end < 0 ? html.length : end + 3
            continue
        }
        const { tag, closes, attributes, end } = tagAt(html, next)
        at = end
        if (!tag) continue
        if (closes) {
            // A tag that closes nothing open is passed over; one that closes an outer element closes those inside it.
            if (stack[stack.length - 1]?.tag !== tag) {
                if (!opened.get(tag)) continue
                while (stack[stack.length - 1]!.tag !== tag) close()
            }
            close()
        } else if (tag === 'br') {
            block().text += '\n'
            block().lineStart = true
        } else if (tag === 'hr') {
            open(tag, attributes)
            writeAsIs('-'.repeat(40))
            close()
        } else if (VOID.has(tag)) continue
        else if (SKIPPED.has(tag) || attribute(attributes, 'data-skip-in-text') === 'true') at = endOf(tag, end)
        else {
            // The two end tags people leave out by habit: an item ends the item before it, a paragraph the paragraph.
            if ((tag === 'li' || tag === 'p') && stack[stack.length - 1]?.tag === tag) close()
            open(tag, attributes)
        }
    }
    while (stack.length > 0) close()
    return page.text
}
