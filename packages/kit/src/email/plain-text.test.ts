import { describe, expect, it } from 'vitest'
import { toPlainText } from './plain-text'

/** What `email-output.test.ts` does not reach: markup a template sets by hand, and markup that is broken or deep. */
describe('toPlainText', () => {
    it.each([
        ['reads entities by name, by number and in hexadecimal', '<p>a&nbsp;&copy;&#8364;&#x20AC;</p>', 'a\u00a0©€€'],
        [
            'leaves an entity it does not know, or that names no character',
            '<p>&foo; &#0; &#9999999;</p>',
            '&foo; &#0; &#9999999;',
        ],
        ['reads an escaped tag as text', '<p>&lt;b&gt; &amp;lt;</p>', '<b> &lt;'],
        [
            'passes over a comment, a style and a script',
            '<p>a<!-- <b> --><style>p > b {}</style><script>1</script>b</p>',
            'ab',
        ],
        ['reads a quoted attribute that holds a >', '<p title="a > b">x</p>', 'x'],
        ['closes what is left open with the element around it', '<div><p>a<b>b</div><p>c', 'ab\n\nc'],
        ['passes over an end tag that closes nothing', '<p>a</b></p></div>b', 'a\n\nb'],
        ['ends at a comment or a tag that never does', '<p>a</p><!-- b', 'a'],
        [
            'leaves out a link to a place in the page, and a link that is its own address',
            '<p><a href="#a">x</a> <a href="mailto:a@b.c">a@b.c</a></p>',
            'x a@b.c',
        ],
        [
            'numbers a list from where it starts',
            '<ol start="9"><li>a</li><li>b<ul><li>c</li></ul></li></ol>',
            ' 9.  a\n 10. b\n     * c',
        ],
    ])('%s', (_what, html, text) => {
        expect(toPlainText(html)).toBe(text)
    })

    // safeinsights/sssb#1217's advisories: a deeply nested document that overflows the call stack or takes minutes.
    it('reads a very deep document, and one of very many tags', () => {
        const depth = 50_000
        expect(toPlainText(`${'<div>'.repeat(depth)}a${'</div>'.repeat(depth)}`)).toBe('a')
        expect(toPlainText(`${'<div data-skip-in-text="true">'.repeat(depth)}a`)).toBe('')
        expect(toPlainText('<b>'.repeat(depth) + '</i>'.repeat(100))).toBe('')
    })
})
