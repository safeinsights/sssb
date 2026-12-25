import { expect, test } from '@playwright/test'
import { signInAs } from './support/people'

/**
 * The profile's "Personal API tokens" section, on the server: a person makes a token, is shown its text once, and revokes
 * it. The static demo's twin is `tests/demo-static/profile-tokens.spec.ts`; what a token opens is `cli-login.spec.ts`'s.
 */
test('a person makes a personal API token, sees its text once, and revokes it', async ({ page }) => {
    const label = `laptop-${Date.now()}`
    await signInAs(page, 'person-admin')
    await page.goto('/en/profile')

    // Hydration-safe: what is typed before React hydrates the form is lost with no error.
    await expect(async () => {
        await page.getByTestId('personal-tokens-form').getByRole('textbox').fill(label, { timeout: 2_000 })
        await expect(page.getByTestId('personal-tokens-create')).toBeEnabled({ timeout: 1_000 })
    }).toPass()
    await page.getByTestId('personal-tokens-create').click()
    const secret = (await page.getByTestId('personal-tokens-secret-text').textContent()) ?? ''
    expect(secret.length).toBeGreaterThan(30)
    await page.getByTestId('personal-tokens-done').click()

    // Listed after a reload, and its text is nowhere on the page.
    await page.reload()
    const row = page.getByTestId('personal-tokens-row').filter({ hasText: label })
    await expect(row).toHaveAttribute('data-state', 'active')
    expect(await page.content()).not.toContain(secret)

    await expect(async () => {
        await row.getByTestId('personal-tokens-revoke').click({ timeout: 2_000 })
        await expect(page.getByTestId('personal-tokens-revoke-yes')).toBeVisible({ timeout: 1_000 })
    }).toPass()
    await page.getByTestId('personal-tokens-revoke-yes').click()
    await expect(row).toHaveAttribute('data-state', 'revoked')
})
