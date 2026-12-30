import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'

/**
 * The static demo's team page lists the team's webhook deliveries under its endpoints (safeinsights/sssb#1337), from
 * `file://`: a job's event queues one, delivering it changes the row, and the card reads in both languages.
 */
const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

/** SSSB's own copy of a `webhooks` key. */
function webhooksMessage(locale: string, key: string): string {
    const file = path.resolve(__dirname, `../../../../packages/kit/src/i18n/messages/${locale}.json`)
    const value = key
        .split('.')
        .reduce<unknown>(
            (node, part) => (node as Record<string, unknown> | undefined)?.[part],
            (JSON.parse(readFileSync(file, 'utf8')) as { webhooks: unknown }).webhooks,
        )
    if (typeof value !== 'string') throw new Error(`the ${locale} catalog has no webhooks.${key}`)
    return value
}

test("the team page shows the team's webhook deliveries", async ({ page }) => {
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId('person-person-admin').click()
    await page.getByTestId('nav-org').click()

    const card = page.getByTestId('webhook-deliveries-card')
    await expect(card.getByTestId('webhook-deliveries-empty')).toBeVisible()
    // The demo's list is the world's own and always current, so there is nothing to refresh or page through.
    await expect(card.getByRole('button')).toHaveCount(0)

    await page.getByTestId('webhook-url').fill('https://hook.example.test/deliveries')
    // The data-testid sits on Mantine's hidden combobox input, which the pills box covers: a forced click opens it.
    await page.getByTestId('webhook-event-kinds').click({ force: true })
    await page.getByRole('option', { name: 'job.status_changed' }).click()
    await page.keyboard.press('Escape')
    await page.getByTestId('webhook-create').click()
    await expect(page.getByTestId('webhook-new-secret-value')).toBeVisible()

    // The endpoint takes another event, added on its card.
    const endpoint = page.getByTestId('webhook-endpoints-list')
    await endpoint.locator('[data-testid^="webhook-endpoint-kinds-"]').first().click()
    await endpoint.locator('[data-testid^="webhook-endpoint-kinds-picker-"]').click({ force: true })
    await page.getByRole('option', { name: 'escalation.created', exact: true }).click()
    await page.keyboard.press('Escape')
    await endpoint.locator('[data-testid^="webhook-endpoint-kinds-save-"]').click()
    await expect(endpoint.locator('.mantine-Badge-root').filter({ hasText: 'escalation.created' })).toBeVisible()

    // A day on, the team's daily job runs, and its event is queued for the endpoint.
    await page.getByTestId('simulator-pill').click()
    await page.getByTestId('simulator-tab-jobs').click()
    await page.getByTestId('simulator-clock-advance-day').click()

    const rows = card.locator('[data-testid^="webhook-delivery-row-"]')
    await expect(rows.first()).toContainText('https://hook.example.test/deliveries')
    await expect(rows.first()).toContainText(webhooksMessage('en', 'deliveryStatus.pending'))

    await page.getByTestId('simulator-tab-hooks').click()
    await page.getByTestId('simulator-hooks-run-due').click()
    await expect(rows.first()).toContainText(webhooksMessage('en', 'deliveryStatus.delivered'))

    await page.getByTestId('simulator-locale-es').click()
    await expect(card.getByRole('heading')).toHaveText(webhooksMessage('es', 'deliveriesTitle'))
    await expect(rows.first()).toContainText(webhooksMessage('es', 'deliveryStatus.delivered'))
})
