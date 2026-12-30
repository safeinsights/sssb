import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { appMessage } from '../catalog'

/**
 * The dashboard's rows at a phone's width (safeinsights/sssb#1365): a status badge read "O.." and a button "Withdr",
 * while the page itself did not scroll sideways, so nothing but the labels themselves shows it. Every button's and
 * badge's label on every card is read, in both languages, over a preset that fills both escalation lists and the
 * attachments, and with the late badge flag on.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

/** The labels a card cuts short, or that run past its edges. */
async function cutLabels(page: Page) {
    return page.locator('main .mantine-Card-root').evaluateAll((cards) =>
        cards.flatMap((card) => {
            const edges = card.getBoundingClientRect()
            return Array.from(card.querySelectorAll<HTMLElement>('.mantine-Button-label, .mantine-Badge-label'))
                .filter((label) => {
                    const box = label.getBoundingClientRect()
                    if (box.width === 0) return false
                    // A pixel of slack: both widths are rounded, each on its own.
                    return label.scrollWidth > label.clientWidth + 1 || box.right > edges.right || box.left < edges.left
                })
                .map((label) => `${card.getAttribute('data-testid')}: ${label.textContent}`)
        }),
    )
}

async function load(page: Page, locale: 'en' | 'es', flags: string[] = []) {
    await page.goto(indexUrl)
    await page.getByTestId('simulator-pill').click()
    if (locale !== 'en') await page.getByTestId('simulator-locale').getByText(locale, { exact: true }).click()
    await page.getByTestId('simulator-tab-snapshots').click()
    await page.getByTestId('preset-load-mid-demo').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(appMessage(locale, 'dashboard.title'))
    for (const flag of flags) {
        const toggle = page.getByTestId(`flag-toggle-${flag}`)
        await toggle.click()
        await expect(toggle).toBeChecked()
    }
    await page.getByTestId('simulator-collapse').click()
}

for (const locale of ['en', 'es'] as const) {
    test(`no button or badge on the dashboard is cut at 390 px, in ${locale}`, async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 })

        // The desk that raised the escalation: the sent list, and the attachments with their kinds and Analyze.
        await load(page, locale)
        await expect(page.locator('[data-testid^="escalation-cancel-"]')).toBeVisible()
        await expect(page.locator('[data-testid^="attachment-analyze-"]')).toBeVisible()
        expect(await cutLabels(page), 'the desk').toEqual([])

        // The team that answers it: the received list, with its two buttons.
        await page.getByTestId('org-switcher').click()
        await page.getByTestId('org-switcher-item-platform').click()
        await expect(page.locator('[data-testid^="escalation-accept-"]')).toBeVisible()
        expect(await cutLabels(page), 'the answering team').toEqual([])
    })

    test(`no late badge in the queue is cut at 390 px, in ${locale}`, async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        await load(page, locale, ['sla-breach-banner'])
        // The late tickets are the oldest ones, past the queue's first page.
        await page.getByTestId('tickets-load-more').click()
        await expect(page.getByTestId('ticket-late').first()).toBeVisible()
        expect(await cutLabels(page)).toEqual([])
    })
}
