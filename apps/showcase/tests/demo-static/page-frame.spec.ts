import path from 'node:path'
import { expect, test } from '@playwright/test'

/**
 * The showcase's sidebar frame (`src/components/app-frame.tsx`) in the static demo: the nav in a column from the `md`
 * breakpoint up, and below it a burger that opens the nav in a drawer. The operators' entry is the app's own nav's, as
 * on the server, and it leads to the operators' page.
 */
const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

async function signIn(page: import('@playwright/test').Page, personId: string) {
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId(`person-${personId}`).click()
    await expect(page.getByTestId('signed-in-as')).toBeVisible()
}

test('the nav sits in a sidebar, and an operator reaches the personal-data page from it', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await signIn(page, 'person-operator')
    const sidebar = page.getByTestId('app-sidebar')
    await expect(sidebar.getByTestId('nav-dashboard')).toBeVisible()
    await expect(sidebar.getByTestId('nav-org')).toBeVisible()
    await expect(page.getByRole('navigation')).toHaveCount(1)
    await expect(page.getByRole('main')).toHaveCount(1)
    await sidebar.getByTestId('nav-personal-data').click()
    await expect(page).toHaveURL(/#\/personal-data$/)
    await expect(page.getByTestId('personal-data-find')).toBeVisible()
})

test('below the breakpoint the nav folds into a drawer the burger opens', async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 800 })
    await signIn(page, 'person-admin')
    await expect(page.getByTestId('app-sidebar')).toBeHidden()
    const burger = page.getByTestId('app-menu-burger')
    await expect(burger).toHaveAttribute('aria-expanded', 'false')
    await burger.click()
    await expect(burger).toHaveAttribute('aria-expanded', 'true')
    const drawer = page.getByTestId('app-drawer-nav')
    await drawer.getByTestId('nav-org').click()
    await expect(page).toHaveURL(/#\/org$/)
    await expect(drawer).toBeHidden()
})
