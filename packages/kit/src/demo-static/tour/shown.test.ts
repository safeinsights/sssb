import { afterEach, describe, expect, it } from 'vitest'
import { whyUnshown } from './shown'

/** happy-dom has no layout, so each element is given its box. */
function add(html: string, boxed: string[]): void {
    document.body.innerHTML = html
    for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
        const has = boxed.includes(el.id)
        el.getBoundingClientRect = () => ({ width: has ? 10 : 0, height: has ? 10 : 0 }) as DOMRect
    }
}
const at = (id: string) => document.getElementById(id)!

afterEach(() => document.body.replaceChildren())

describe('whyUnshown', () => {
    it('finds a boxed, visible element shown', () => {
        add('<button id="a">x</button>', ['a'])
        expect(whyUnshown(at('a'))).toBeNull()
    })

    it.each([
        ['<button id="a">x</button>', [], 'it has no box'],
        ['<button id="a" style="visibility: hidden">x</button>', ['a'], 'visibility: hidden'],
        ['<div id="w" style="display: none"><button id="a">x</button></div>', ['a'], 'display: none on div#w'],
        ['<div id="w" hidden><button id="a">x</button></div>', ['a'], 'hidden on div#w'],
    ])('says why %s is not shown', (html, boxed, why) => {
        add(html, boxed)
        expect(whyUnshown(at('a'))).toBe(why)
    })

    it('counts a control hidden visually as shown where its label is', () => {
        add('<input id="a" type="checkbox"><label for="a" id="l">x</label>', ['l'])
        expect(whyUnshown(at('a'))).toBeNull()
    })

    it('asks what the caller adds of the element and of its labels', () => {
        add('<input id="a" type="checkbox"><label for="a" id="l">x</label>', ['a', 'l'])
        expect(whyUnshown(at('a'), () => 'faded')).toBe('faded')
        expect(whyUnshown(at('a'), (node) => (node.id === 'a' ? 'faded' : null))).toBeNull()
    })
})
