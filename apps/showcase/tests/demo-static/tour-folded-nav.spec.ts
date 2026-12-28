import path from 'node:path'
import { expect, test } from '@playwright/test'
import { onStep, pressNext, startTour, watchTour } from '@sssb/kit/testing/e2e'
import { tours } from '../../src/app-config/tours'

/**
 * One tour script for both layouts (safeinsights/sssb#1223): below Mantine's `md` the nav is folded into the burger's
 * drawer, and the invite tour's second step opens it only there (an optional click), then presses the drawer's link, not
 * the hidden sidebar's. The step collapses the Simulator's panel first and opens it again after, which needs its pill
 * clear of the bar. Walked through that step with every watcher on, `hiddenPress` included, at a phone width and a
 * desktop width.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const TOUR = tours.find((tour) => tour.id === 'invite-from-preset')!

for (const [width, height] of [
    [390, 844],
    [1440, 900],
] as const) {
    test(`a tour's nav press shows at ${width} by ${height}`, async ({ page }) => {
        test.setTimeout(120_000)
        await page.setViewportSize({ width, height })
        await page.goto(indexUrl)
        const watch = await watchTour(page)
        await startTour(page, TOUR)
        await onStep(page, 1)
        await pressNext(page)
        await onStep(page, 2)
        expect(watch.faults()).toEqual([])
    })
}
