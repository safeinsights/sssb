import path from 'node:path'
import { expect, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'

/**
 * THE GATE for tours: every registered tour must run to its last step from `file://`, finding every
 * element it drives along the way.
 *
 * A tour that runs end to end IS an e2e walkthrough — it signs in, files an email into the desk,
 * assigns the ticket that email became, holds the world, watches an autonomous actor finish a job,
 * registers a webhook endpoint and accepts an escalation — so wiring it into `pnpm e2e:demo-static`
 * costs one spec and buys the thing that stops tours rotting: a screen change that breaks the
 * walkthrough fails the build instead of embarrassing someone in front of a stakeholder.
 *
 * The loop is exactly what a viewer does (press Next, read, press Next), which is deliberate: the
 * `advance` scripts where every submission lives only run on that press, so a gate that clicked
 * through some other way would not be testing the tour people actually watch.
 *
 * The verdict is the run REPORT the overlay leaves behind: `data-misses="0"`. The driver keeps a tour
 * alive through a missing element (stranding a viewer mid-story is worse than finishing awkwardly) and
 * records it instead, so "the tour finished" is not by itself proof — "the tour finished having found
 * everything" is.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

/** The card each show action puts over the app (safeinsights/sssb#522): a step that shows one must show it. */
const stageCards: Record<string, string> = {
    showEmail: 'tour-stage-email',
    showJob: 'tour-stage-job-card',
    showActor: 'tour-stage-actor',
}

for (const tour of tours) {
    test(`tour "${tour.id}" runs to completion from file://`, async ({ page }) => {
        // Fast speed removes the reading pauses, but not the waits for the world itself (an actor
        // claiming a job takes as long as it takes), so this is minutes of narration in ~30 seconds.
        test.setTimeout(180_000)

        await page.goto(indexUrl)
        await page.getByTestId('simulator-pill').click()
        await page.getByTestId('simulator-tab-tours').click()
        await page.getByTestId('tour-fast').click()
        await page.getByTestId(`tour-start-${tour.id}`).click()

        await expect(page.getByTestId('tour-bar')).toBeVisible()
        for (let step = 1; step <= tour.steps.length; step += 1) {
            await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(step))
            // A step's own card is up over the app (it stays until Next), showing what the world just did.
            for (const action of tour.steps[step - 1]?.script ?? []) {
                const card = stageCards[action[0]]
                if (card) await expect(page.getByTestId(card), `step ${step}: ${action[0]}`).toBeVisible()
            }
            // Fail on the step that broke rather than only in the summary, so the failure names it.
            await expect(page.getByTestId('tour-miss')).toHaveCount(0)
            await page.getByTestId('tour-next').click()
        }

        const report = page.getByTestId('tour-report')
        await expect(report).toBeVisible()
        await expect(report).toHaveAttribute('data-misses', '0')
    })
}

// The click guard (safeinsights/sssb#520), with a real pointer: a viewer's click on the app mid-tour reaches the shield,
// never the app, and asks whether to leave; the story stays where it was. The first tour is enough to prove the host.
for (const tour of tours.slice(0, 1)) {
    test(`a viewer's click mid-tour is held and asks to continue or leave ("${tour.id}")`, async ({ page }) => {
        await page.goto(indexUrl)
        await page.getByTestId('simulator-pill').click()
        await page.getByTestId('simulator-tab-tours').click()
        await page.getByTestId('tour-fast').click()
        await page.getByTestId(`tour-start-${tour.id}`).click()
        await page.getByTestId('tour-next').click()
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', '2')

        // The Team link would navigate; under the shield it must not. Step 2's spotlight scrolls its card to the middle
        // of the screen, so wait for it to light, then scroll back up to the header (the wheel and scrolling still work).
        await expect(page.getByTestId('tour-spotlight')).toBeVisible()
        await page.evaluate(() => window.scrollTo(0, 0))
        await expect(page.getByTestId('nav-org')).toBeInViewport()
        const before = page.url()
        const teamLink = await page.getByTestId('nav-org').boundingBox()
        expect(teamLink).not.toBeNull()
        await page.mouse.click(teamLink!.x + teamLink!.width / 2, teamLink!.y + teamLink!.height / 2)

        await expect(page.getByTestId('tour-guard')).toBeVisible()
        expect(page.url()).toBe(before)
        await page.getByTestId('tour-guard-continue').click()
        await expect(page.getByTestId('tour-guard')).toHaveCount(0)
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', '2')

        // Esc offers to leave, and Leave ends the tour.
        await page.keyboard.press('Escape')
        await page.getByTestId('tour-guard-leave').click()
        await expect(page.getByTestId('tour-bar')).toHaveCount(0)
        await expect(page.getByTestId('tour-report')).toBeVisible()
    })
}
