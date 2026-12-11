import { expect, type Page } from '@playwright/test'
import { welcome } from './catalog'

/**
 * What the page frame (`src/components/app-frame.tsx`) shows around a signed-in page. The server's spec and the static
 * demo's both call this, so a change to the frame changes one list: one component lays out both hosts, and this checks
 * that each host hands it the same parts.
 */
export async function expectPageFrame(page: Page) {
    const appName = welcome('en')['appName']
    expect(appName).toBeTruthy()
    const header = page.locator('[data-sssb-app-header]')
    await expect(header.locator('[data-part="appName"]')).toHaveText(appName ?? '')
    await expect(header.getByTestId('active-tenant')).toBeVisible()
    await expect(header.getByTestId('user-menu')).toBeVisible()
    // The nav's links, wherever the frame lays them out: in the header, or in a sidebar. At a width where the frame
    // shows its nav: a frame that hides it below a breakpoint (behind a burger, say) has no visible `nav` there.
    const nav = page.getByRole('navigation')
    await expect(nav).toHaveCount(1)
    await expect(nav.getByTestId('nav-dashboard')).toBeVisible()
    await expect(nav.getByTestId('nav-org')).toBeVisible()
    // No bell: this app's server shows no notifications yet.
    await expect(page.getByTestId('notification-bell')).toHaveCount(0)
    await expect(page.getByTestId('signed-in-as')).toBeVisible()
}

/** The nav's Team link leads to the team page, in whichever host the page is. */
export async function expectTeamLink(page: Page) {
    await page.getByTestId('nav-org').click()
    await expect(page.getByTestId('member-table')).toBeVisible()
}
