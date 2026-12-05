import { expect, test } from '@playwright/test'
import { coldRoute } from './support/budgets'
import { signInAs } from './support/people'

/**
 * The display time zone through the whole stack (safeinsights/sssb#454): a team admin sets the team's zone on the org
 * page, the server resolves it for the next request (the request config and the layout's `DisplayTimeZone`), and a time
 * SSSB renders carries the zone's short name. Asia/Tokyo has no DST and its English short name is `GMT+9`, so the
 * assertion does not depend on the date the suite runs. The team's zone is cleared at the end whatever happens, so no
 * other spec sees it.
 */
test("a team's display time zone reaches the times SSSB shows", async ({ page }) => {
    await signInAs(page, 'person-admin')
    try {
        await page.goto('/en/org')
        const select = page.getByTestId('org-time-zone-select')
        const option = page.getByRole('option', { name: 'Asia/Tokyo', exact: true })
        // Hydration-safe: the card renders once its GET lands, and a click before React attaches is swallowed.
        await expect(async () => {
            if (!(await option.isVisible())) await select.fill('Asia/Tokyo', { timeout: 2_000 })
            await option.click({ timeout: 2_000 })
            await expect(select).toHaveValue('Asia/Tokyo', { timeout: 1_000 })
        }).toPass({ timeout: coldRoute(30_000) })
        await page.getByTestId('org-time-zone-save').click()
        // The save reloads the page, which reads the team's zone back.
        await expect(page.getByTestId('org-time-zone-select')).toHaveValue('Asia/Tokyo', { timeout: coldRoute(30_000) })

        await page.goto('/en/dashboard')
        await expect(page.getByTestId('export-card')).toBeVisible({ timeout: coldRoute(30_000) })
        const rows = page.getByTestId('export-job')
        const before = await rows.count()
        await page.getByTestId('export-run').click()
        await expect(rows).toHaveCount(before + 1)
        await expect(rows.first().getByTestId('job-timeline-entry-queued')).toContainText('GMT+9')
    } finally {
        const cleared = await page.request.put('/api/org/time-zone', {
            headers: { 'content-type': 'application/json' },
            data: { timeZone: null },
        })
        expect(cleared.status()).toBe(200)
    }
})
