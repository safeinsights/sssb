import { expect, test } from '@playwright/test'
import { TOTP_PERIOD_SECONDS, totpCode } from '@sssb/kit/testing/e2e'

/**
 * A server that requires a second factor of every session (the `second-factor-required` project's own, with
 * `AUTH_SECOND_FACTOR=all`): a person with none signs in and is sent to the security page, the API refuses them, they
 * set up an authenticator app, sign in again with its next code, and land where they were going.
 */
const PERSON = 'person-owner'

test('a person with no second factor sets one up, signs in with it and gets in', async ({ page }) => {
    // Signs in, and is sent from the dashboard to the security page.
    await page.goto('/en/dashboard')
    await page.waitForURL('**/en/signin')
    await page.getByTestId(`person-${PERSON}`).click()
    await page.waitForURL('**/en/security?returnTo=%2Fen%2Fdashboard')
    await expect(page.getByTestId('security-pending-lead')).toBeVisible()

    // A route refuses the session, and says why.
    const refused = await page.evaluate(async () => {
        const response = await fetch('/api/personal-data')
        return [response.status, await response.json()]
    })
    expect(refused).toEqual([401, { error: 'second-factor-required' }])

    // The Set up button can be pressed before the page is interactive and then does nothing, so it is pressed again
    // until the secret is there.
    const secretText = page.getByTestId('security-secret')
    await expect(async () => {
        if (!(await secretText.isVisible())) await page.getByTestId('security-set-up').click({ timeout: 2_000 })
        await expect(secretText).toBeVisible({ timeout: 4_000 })
    }).toPass()
    const secret = (await secretText.textContent())!.trim()
    await page.getByTestId('security-code').fill(totpCode(secret, Date.now()))
    await page.getByTestId('security-code').press('Enter')
    await page.getByTestId('security-backup-saved').check()
    await page.getByTestId('security-done').click()

    // Setting one up is not passing one: sign in again, with the next step's code (the set-up's was taken).
    await page.getByTestId('security-sign-in-again').click()
    await page.waitForURL('**/en/signin?returnTo=%2Fen%2Fdashboard')
    await page.getByTestId(`person-${PERSON}`).click()
    const code = page.locator('[data-testid="second-factor-step"] input[name="code"]')
    await code.fill(totpCode(secret, Date.now() + TOTP_PERIOD_SECONDS * 1000))
    await code.press('Enter')

    await page.waitForURL('**/en/dashboard')
    await expect(page.getByTestId('signed-in-as')).toBeVisible()
})
