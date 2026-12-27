import path from 'node:path'
import { expect, test } from '@playwright/test'
import { walkTour, watchTour } from '@sssb/kit/testing/e2e'
import { tours } from '../../src/app-config/tours'

/**
 * One tour script for both layouts (safeinsights/sssb#1223): below Mantine's `md` the nav is folded into the burger's
 * drawer, and the ticket tour's nav presses open it only there (an optional click), then press the drawer's link, not
 * the hidden sidebar's. Walked with every watcher on, `hiddenPress` included, at a phone width and a desktop width.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const TOUR = tours.find((tour) => tour.id === 'ticket-end-to-end')!

for (const [width, height] of [
    [390, 844],
    [1440, 900],
] as const) {
    test(`the ticket tour walks its nav at ${width} by ${height}, pressing only what shows`, async ({ page }) => {
        test.setTimeout(TOUR.steps.length * 45_000)
        await page.setViewportSize({ width, height })
        await page.goto(indexUrl)
        const watch = await watchTour(page)
        await walkTour(page, TOUR)
        expect(watch.faults()).toEqual([])
    })
}
