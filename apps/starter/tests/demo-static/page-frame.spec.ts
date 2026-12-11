import path from 'node:path'
import { expect, test } from '@playwright/test'
import { welcome } from '../catalog'

/**
 * The page frame (`src/components/app-frame.tsx`) around a signed-in page, as the static demo renders it through
 * `DemoShell`'s `frame`. The server's spec of the same name checks the same parts.
 */
const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

test('the page frame shows the product, the tenant and the user menu, and no bell', async ({ page }) => {
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId('person-person-owner').click()
    const header = page.locator('[data-sssb-app-header]')
    await expect(header.locator('[data-part="appName"]')).toHaveText(welcome('en').appName ?? '')
    await expect(header.getByTestId('active-tenant')).toBeVisible()
    await expect(header.getByTestId('user-menu')).toBeVisible()
    await expect(page.getByTestId('notification-bell')).toHaveCount(0)
    await expect(page.getByTestId('signed-in-as')).toBeVisible()
})
