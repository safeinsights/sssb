import { test } from '@playwright/test'
import { expectPageFrame } from '../page-frame'

/**
 * The page frame (`src/components/app-frame.tsx`) around a signed-in page, as the server renders it. The static demo's
 * spec of the same name checks the same parts, through the same `expectPageFrame`.
 */
test('the page frame shows the product, the tenant and the user menu, and no bell', async ({ page }) => {
    await page.goto('/en/signin')
    await page.getByTestId('person-person-owner').click()
    await page.waitForURL('**/dashboard')
    await expectPageFrame(page)
})
