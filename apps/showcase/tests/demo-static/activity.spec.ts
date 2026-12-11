import path from 'node:path'
import { expect, test } from '@playwright/test'

/** The static demo's twin of the team's activity (safeinsights/sssb#473): the same screen over the demo's world. */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

test('a team admin finds what they just did in the team activity, and filters it', async ({ page }) => {
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId('person-person-admin').click()
    await expect(page.getByTestId('signed-in-as')).toContainText('Dana Okoye')

    // Invite someone: the team's trail records it.
    await page.getByTestId('nav-org').click()
    await page.getByTestId('invite-email').fill('activity-demo@example.test')
    await page.getByTestId('invite-submit').click()
    await expect(page.getByTestId('invite-sent')).toBeVisible()

    await page.getByTestId('org-activity-link').click()
    const row = page.getByTestId('audit-list-row').filter({ hasText: 'invited someone' })
    await expect(row.first()).toContainText('Dana Okoye')
    // Nothing of the invited address is in the trail.
    await expect(page.getByTestId('audit-list-table')).not.toContainText('activity-demo@example.test')

    await page.getByTestId('audit-list-search').fill('no such thing at all')
    await page.getByTestId('audit-list-apply').click()
    await expect(page.getByTestId('audit-list-empty')).toBeVisible()
    await page.getByTestId('audit-list-clear').click()
    await expect(row.first()).toBeVisible()
})
