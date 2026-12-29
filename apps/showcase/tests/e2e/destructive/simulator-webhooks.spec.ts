import { rmSync } from 'node:fs'
import path from 'node:path'
import { expect, type Locator, type Page, test } from '@playwright/test'
// The e2e VERIFIES the egress signature the app produced, proving the template teaches both halves of the
// scheme end to end. A spec reaches the kit only through `@sssb/kit/testing/e2e`: Node loads specs, and that
// entry is the seam-free one SSSB ships compiled (ADR-0014 part 2).
import { registerWebhookEndpoint, verifyWebhookSignature, WEBHOOK_REPLAY_TOLERANCE_MS } from '@sssb/kit/testing/e2e'
import { openSimulatorPanel } from '../support/simulator'
import { worldPath } from '../support/worlds'

/**
 * Destructive: registers webhook endpoints, drains cross-tenant deliveries into pglite, and
 * writes the fake catch-store + failure toggle under .data — so it must not race the fullyParallel main
 * suite. It resets the world at the start and clears the webhook/simulator/mail residue afterwards.
 */
const dataRoot = worldPath()
const residue = [path.join(dataRoot, 'webhooks'), path.join(dataRoot, 'simulator'), path.join(dataRoot, 'emails')]

function clearResidue() {
    for (const target of residue) {
        try {
            rmSync(target, { force: true, recursive: true })
        } catch {
            // never existed / already gone — fine
        }
    }
}

test.beforeAll(clearResidue)
test.afterAll(clearResidue)

const URL_OK = 'https://hook-ok.example.test/webhook'
const URL_FAIL = 'https://hook-fail.example.test/webhook'

async function signInAs(page: Page, personId: string) {
    await page.goto('/en/signin')
    await page.getByTestId(`person-${personId}`).click()
    await page.waitForURL('**/dashboard')
}

/** Register an endpoint via the org-admin card, returning the once-shown signing secret (SSSB's e2e helper). */
const registerEndpoint = (page: Page, url: string): Promise<string> =>
    registerWebhookEndpoint(page, { url, eventKinds: ['job.status_changed'] })

/**
 * Reads the delivery id off a `simulator-hook-delivery-<id>` row's own `data-testid` — so a caller can
 * pin later assertions to this exact row. The seed world runs a daily and a weekly job schedule
 * (packages/seed/src/index.ts), and the clock-advance below can cross one of those windows: that spawns
 * a fresh webhook delivery for the same endpoint, and `listDeliveriesForWorld` orders newest-first, so an
 * unscoped `.first()` over "endpoint URL + status" would silently latch onto the new row instead of the
 * one under test. Scoping by id sidesteps the collision instead of assuming the seed schedule can't fire.
 */
async function deliveryIdOf(row: Locator): Promise<string> {
    const testId = await row.getAttribute('data-testid')
    const id = testId?.replace(/^simulator-hook-delivery-/, '')
    if (!id) throw new Error(`expected a simulator-hook-delivery-<id> row, got data-testid="${testId}"`)
    return id
}

test('register endpoints, deliver + sign, then fail → retry → recover', async ({ page }) => {
    // Dana is admin of the frontline team (tenant northwind) — her active org on sign-in.
    await signInAs(page, 'person-admin')

    // Fresh world so no stray endpoints/deliveries from earlier runs.
    const reset = await page.request.post('/api/simulator/reset', { data: {} })
    expect(reset.ok()).toBeTruthy()

    // --- Register two endpoints via the org-admin card; capture each once-shown secret. ---
    await page.goto('/en/org')
    await expect(page.getByTestId('webhook-endpoints-card')).toBeVisible()
    const secretOk = await registerEndpoint(page, URL_OK)
    const secretFail = await registerEndpoint(page, URL_FAIL)
    expect(secretOk).toMatch(/^whsec_/)
    expect(secretFail).toMatch(/^whsec_/)
    expect(secretOk).not.toBe(secretFail)

    // --- Open Simulator Hooks; toggle the second endpoint to fail. ---
    await openSimulatorPanel(page)
    await page.getByTestId('simulator-tab-hooks').click()
    const failEndpointRow = page.locator('[data-testid^="simulator-hook-endpoint-"]').filter({ hasText: URL_FAIL })
    await expect(failEndpointRow).toBeVisible()
    await failEndpointRow.locator('[data-testid^="simulator-hook-fail-"]').click()
    // Wait until the toggle is confirmed server-side (the button reflects the refetched failing state)
    // before triggering + draining, so the drain deterministically sees this endpoint as failing.
    await expect(failEndpointRow.locator('[data-testid^="simulator-hook-fail-"]')).toHaveText('Recover')

    // --- Trigger an event: an export job's status changes emit job.status_changed to both endpoints. ---
    const job = await page.request.post('/api/jobs', {
        headers: { 'content-type': 'application/json' },
        data: { kind: 'export-tickets' },
    })
    expect(job.ok()).toBeTruthy()

    // --- Deliver due now: the OK endpoint delivers, the FAIL endpoint fails (armed for retry). ---
    await page.getByTestId('simulator-hooks-run-due').click()

    // The OK endpoint has a DELIVERED delivery whose signature VERIFIES against its secret + body.
    const deliveredRow = page
        .locator('[data-testid^="simulator-hook-delivery-"]')
        .filter({ hasText: URL_OK })
        .filter({ hasText: 'delivered' })
        .first()
    await expect(deliveredRow).toBeVisible({ timeout: 15_000 })
    await deliveredRow.locator('[data-testid^="simulator-hook-delivery-toggle-"]').click()
    const signature = (
        await deliveredRow.locator('[data-testid^="simulator-hook-delivery-signature-"]').textContent()
    )?.trim()
    const body = (await deliveredRow.locator('[data-testid^="simulator-hook-delivery-body-"]').textContent()) ?? ''
    expect(signature).toMatch(/^t=\d+,v1=[0-9a-f]+$/)
    const verified = verifyWebhookSignature(body, signature ?? '', secretOk, {
        toleranceMs: WEBHOOK_REPLAY_TOLERANCE_MS,
    })
    expect(verified).toEqual({ ok: true })

    // The FAIL endpoint has a FAILED delivery with at least one attempt, not delivered.
    const failedRow = page
        .locator('[data-testid^="simulator-hook-delivery-"]')
        .filter({ hasText: URL_FAIL })
        .filter({ hasText: 'failed' })
        .first()
    await expect(failedRow).toBeVisible()
    // The count alone: `toContainText('1')` would also pass on 10 or 12. The label holds no other digit.
    await expect(failedRow.locator('[data-testid^="simulator-hook-delivery-attempts-"]')).toHaveText(/^\D*1\D*$/)

    // Pin the rest of the test to this exact delivery (see deliveryIdOf) rather than re-filtering the
    // list, which a clock advance can grow with unrelated rows for the same endpoint.
    const failedDeliveryId = await deliveryIdOf(failedRow)
    const trackedDelivery = page.locator(`[data-testid="simulator-hook-delivery-${failedDeliveryId}"]`)

    // --- Advance the world clock past the backoff → the failing delivery is retried (attempts grow). ---
    await page.getByTestId('simulator-tab-jobs').click()
    await page.getByTestId('simulator-clock-advance-hour').click()
    await page.getByTestId('simulator-tab-hooks').click()
    await expect(
        trackedDelivery.locator(`[data-testid="simulator-hook-delivery-attempts-${failedDeliveryId}"]`),
    ).toHaveText(/^\D*2\D*$/, { timeout: 15_000 })

    // --- Recover: toggle failure off, advance again → the delivery now succeeds (durable outcome). ---
    const recoverRow = page.locator('[data-testid^="simulator-hook-endpoint-"]').filter({ hasText: URL_FAIL })
    await recoverRow.locator('[data-testid^="simulator-hook-fail-"]').click()
    await expect(recoverRow.locator('[data-testid^="simulator-hook-fail-"]')).toHaveText('Fail')
    await page.getByTestId('simulator-tab-jobs').click()
    await page.getByTestId('simulator-clock-advance-hour').click()
    await page.getByTestId('simulator-tab-hooks').click()
    await expect(
        trackedDelivery.locator(`[data-testid="simulator-hook-delivery-status-${failedDeliveryId}"]`),
    ).toHaveText('delivered', { timeout: 15_000 })
})

test('an endpoint turned off is sent nothing, and a removed one is gone', async ({ page }) => {
    const url = 'https://hook-off.example.test/webhook'
    const other = 'https://hook-on.example.test/webhook'
    await signInAs(page, 'person-admin')
    expect((await page.request.post('/api/simulator/reset', { data: {} })).ok()).toBeTruthy()
    await page.goto('/en/org')
    await registerEndpoint(page, url)
    await registerEndpoint(page, other)
    const row = page.locator('[data-testid^="webhook-endpoint-"]').filter({ hasText: url }).first()
    const id = (await row.getAttribute('data-testid'))!.replace('webhook-endpoint-', '')

    // Turned off, and still off when the page is read again. The switch's input is drawn over, so its label is pressed.
    const toggle = page.getByTestId(`webhook-endpoint-toggle-${id}`)
    await toggle.click({ force: true })
    await expect(toggle).not.toBeChecked()
    await page.reload()
    await expect(toggle).not.toBeChecked()
    expect((await page.request.post('/api/jobs', { data: { kind: 'export-tickets' } })).ok()).toBeTruthy()
    // The endpoint left on is sent the job's changes, so the one turned off would have been too.
    const { deliveries } = (await (await page.request.get('/api/webhook-deliveries')).json()) as {
        deliveries: { endpointUrl: string }[]
    }
    expect(deliveries.length).toBeGreaterThan(0)
    expect(new Set(deliveries.map((delivery) => delivery.endpointUrl))).toEqual(new Set([other]))

    await expect(async () => {
        const remove = page.getByTestId(`webhook-endpoint-delete-${id}`)
        if (await remove.isVisible()) await remove.click({ timeout: 2_000 })
        await expect(remove).toHaveCount(0, { timeout: 2_000 })
    }).toPass()
    await page.reload()
    await expect(page.getByTestId('webhook-endpoints-list')).toContainText(other)
    await expect(page.getByTestId('webhook-endpoints-list')).not.toContainText(url)
})

test('an endpoint takes another event once it is added on its card, and its secret is not shown again', async ({
    page,
}) => {
    await signInAs(page, 'person-admin')
    await page.goto('/en/org')
    // Its own, so a retry in the same world finds one row and not two.
    const url = `https://hook-kinds-${Date.now()}.example.test/webhook`
    await registerEndpoint(page, url)
    const row = page.getByTestId('webhook-endpoints-list').locator(':scope > div').filter({ hasText: url })
    await expect(row.locator('[data-testid^="webhook-endpoint-missing-"]')).toContainText('escalation.created')

    await row.locator('[data-testid^="webhook-endpoint-kinds-"]').first().click()
    // The test id sits on Mantine's hidden combobox input, which the pills box covers: a forced click opens it.
    await row.locator('[data-testid^="webhook-endpoint-kinds-picker-"]').click({ force: true })
    await page.getByRole('option', { name: 'escalation.created', exact: true }).click()
    await page.keyboard.press('Escape')
    await row.locator('[data-testid^="webhook-endpoint-kinds-save-"]').click()

    // The row's own badges, once the list has been read again.
    await expect(row.locator('.mantine-Badge-root').filter({ hasText: 'escalation.created' })).toBeVisible()
    await expect(row.locator('[data-testid^="webhook-endpoint-missing-"]')).not.toContainText('escalation.created')
    await expect(page.getByTestId('webhook-new-secret')).toHaveCount(0)

    // It is the server's: a reload shows the same.
    await page.reload()
    await expect(row.locator('.mantine-Badge-root').filter({ hasText: 'escalation.created' })).toBeVisible()
})
