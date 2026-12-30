import path from 'node:path'
import { expect, test } from '@playwright/test'
import { walkTour } from '@sssb/kit/testing/e2e'
import { tours } from '../../src/app-config/tours'

/**
 * Both tours at a phone's width (safeinsights/sssb#747). The Simulator's panel takes nearly the whole width there, so a
 * step that shows the app has to put it away first. A walk's misses count a light under the panel, but nothing counts a
 * press or a read under it (the watchers do not ask what is drawn over a control), so this asks, on each such step.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

/** The steps that show the app, by their narration's key. A step added to a tour for the app belongs here. */
const APP_STEPS: Record<string, string[]> = {
    'ticket-end-to-end': [2, 5, 8, 10, 11, 12, 15].map((step) => `tours.ticketStep${step}`),
    'invite-from-preset': [1, 5, 6].map((step) => `tours.inviteStep${step}`),
}

for (const [width, height] of [
    [390, 844],
    [360, 640],
] as const)
    for (const tour of tours)
        test(`${tour.id} walks clean at ${width} by ${height}, the panel away from every step that shows the app`, async ({
            page,
        }) => {
            test.setTimeout(tour.steps.length * 45_000)
            await page.setViewportSize({ width, height })
            await page.goto(indexUrl)
            const expected = APP_STEPS[tour.id] ?? []
            const checked: string[] = []
            await walkTour(page, tour, {
                onStep: async (step) => {
                    const { textKey } = tour.steps[step - 1]!
                    if (!expected.includes(textKey)) return
                    await expect(page.getByTestId('simulator-panel'), `step ${step} shows the app`).toBeHidden()
                    checked.push(textKey)
                },
            })
            expect(expected.length, `APP_STEPS names ${tour.id}'s steps`).toBeGreaterThan(0)
            expect(checked, 'every step named for the app was walked').toEqual(expected)
        })
