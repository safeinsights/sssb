import path from 'node:path'
import { expect, test } from '@playwright/test'
import { TOTP_PERIOD_SECONDS, totpCode } from '@sssb/kit/testing/e2e'

/**
 * The step-up before a webhook endpoint, from `file://` with a second factor required (`?second-factor=all`): once the
 * second factor passed is no longer recent, creating an endpoint asks for a code in SSSB's own dialog, and makes the
 * endpoint only when one is taken. The browser's clock is faked, so "recent" is moved rather than waited out.
 */
const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}?second-factor=all`
const PERSON = 'person-admin'

test('a webhook endpoint asks for a second factor again once the one passed is old', async ({ page }) => {
    await page.clock.install()
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId(`person-${PERSON}`).click()
    await expect(page.getByTestId('security-pending-lead')).toBeVisible()

    await page.getByTestId('security-set-up').click()
    const secret = (await page.getByTestId('security-secret').textContent())!.trim()
    const now = () => page.evaluate(() => Date.now())
    await page.getByTestId('security-code').fill(totpCode(secret, await now()))
    await page.getByTestId('security-code').press('Enter')
    // `textContent` waits for the list, which `allTextContents` would read as empty before it is drawn.
    const backupCode = (await page.getByTestId('security-backup-codes').locator('li').first().textContent())!.trim()
    await page.getByTestId('security-backup-saved').check()
    await page.getByTestId('security-done').click()

    await page.getByTestId('security-sign-in-again').click()
    await page.getByTestId(`person-${PERSON}`).click()
    const code = page.locator('[data-testid="second-factor-step"] input[name="code"]')
    await code.fill(totpCode(secret, (await now()) + TOTP_PERIOD_SECONDS * 1000))
    await code.press('Enter')
    await expect(page.getByTestId('signed-in-as')).toBeVisible()

    await page.clock.fastForward('30:00')
    await page.getByTestId('nav-org').click()
    await page.getByTestId('webhook-url').fill('https://hook.example.test/step-up')
    // The data-testid sits on Mantine's hidden combobox input, which the pills box covers: a forced click opens it.
    await page.getByTestId('webhook-event-kinds').click({ force: true })
    await page.getByRole('option', { name: 'job.status_changed' }).click()
    await page.keyboard.press('Escape')
    await page.getByTestId('webhook-create').click()

    await expect(page.getByTestId('confirm-identity')).toBeVisible()
    await expect(page.getByTestId('webhook-new-secret-value')).toHaveCount(0)
    await page.getByTestId('confirm-identity-switch').click()
    await page.getByTestId('confirm-identity-code').fill(backupCode)
    await page.getByTestId('confirm-identity-submit').click()

    await expect(page.getByTestId('webhook-new-secret-value')).toBeVisible()
    await expect(page.getByTestId('confirm-identity')).toBeHidden()
})
