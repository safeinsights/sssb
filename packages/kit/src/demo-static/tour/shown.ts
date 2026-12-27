/**
 * What "shown" means to a tour (safeinsights/sssb#1223), said once and used by both who judge it: the driver, which
 * resolves a selector to its first shown match, and the walk's `hiddenPress` watcher (`@sssb/kit/testing/e2e`), which
 * fails a press on what the viewer cannot see. An element is shown when it has a box with width and height, is not
 * `visibility: hidden`, and neither it nor anything above it is `display: none` or carries `hidden`. A control the page
 * hides visually (a switch's native input) is shown where one of its labels is. Opacity is not part of it: something
 * fading in is shown. A caller that judges more (the watcher's opacity) passes it as `also`, asked of the element and of
 * each label alike.
 *
 * Self-contained, naming nothing outside itself but the page's globals: the watcher sends its source into the page.
 */
export function whyUnshown(element: Element, also?: (node: Element) => string | null): string | null {
    const describe = (node: Element) => {
        const testId = node.getAttribute('data-testid')
        if (testId) return `[data-testid="${testId}"]`
        return `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ''}`
    }
    const why = (node: Element): string | null => {
        const box = node.getBoundingClientRect()
        if (box.width === 0 || box.height === 0) return 'it has no box'
        // `visibility` is inherited, so the node's own says it.
        if (getComputedStyle(node).visibility === 'hidden') return 'visibility: hidden'
        for (let at: Element | null = node; at; at = at.parentElement) {
            // Checked itself: not every engine styles `[hidden]` as `display: none`.
            if (at.hasAttribute('hidden')) return `hidden on ${describe(at)}`
            if (getComputedStyle(at).display === 'none') return `display: none on ${describe(at)}`
        }
        return also?.(node) ?? null
    }
    const own = why(element)
    if (own === null) return null
    const labels = 'labels' in element ? Array.from((element as HTMLInputElement).labels ?? []) : []
    return labels.some((label) => why(label) === null) ? null : own
}
