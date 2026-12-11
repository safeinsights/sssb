import { expect, test } from '@playwright/test'
import { welcome } from '../catalog'

/**
 * The page frame (`src/components/app-frame.tsx`) around a signed-in page, as the server renders it. The static demo's
 * spec of the same name checks the same parts: one component lays out both, so the two lists stay equal.
 */
test('the page frame shows the product, the tenant and the user menu, and no bell', async ({ page }) => {
    await page.goto('/en/signin')
    await page.getByTestId('person-person-owner').click()
    await page.waitForURL('**/dashboard')
    const header = page.locator('[data-sssb-app-header]')
    await expect(header.locator('[data-part="appName"]')).toHaveText(welcome('en').appName ?? '')
    await expect(header.getByTestId('active-tenant')).toBeVisible()
    await expect(header.getByTestId('user-menu')).toBeVisible()
    await expect(page.getByTestId('notification-bell')).toHaveCount(0)
    await expect(page.getByTestId('signed-in-as')).toBeVisible()
})
