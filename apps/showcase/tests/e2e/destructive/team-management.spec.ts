import { rmSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { worldPath } from '../support/worlds'

/**
 * Team management end to end (safeinsights/sssb#123): the org page's controls against SSSB's team handlers and the fake
 * identity provider. Destructive because it changes roles, removes a member and renames the team, which outlive the
 * page: it puts back what it changed (the identity provider's overlays, and the team's name, which is a database row).
 * Frontline Desk holds Dana (admin), Sam (staff) and Marisol (member).
 */
test.describe.configure({ mode: 'serial' })

const overlays = [worldPath('auth', 'team.json'), worldPath('auth', 'org-names.json')]
function clearOverlays() {
    for (const file of overlays) rmSync(file, { force: true })
}
test.beforeAll(clearOverlays)
test.afterAll(clearOverlays)

async function signInAs(page: Page, personId: string) {
    // A signed-in session never sees the picker: start each person from no session.
    await page.context().clearCookies()
    await page.goto('/en/signin')
    await page.getByTestId(`person-${personId}`).click()
    await page.waitForURL('**/dashboard')
    await page.goto('/en/org')
    await expect(page.getByTestId('member-table')).toBeVisible()
}

async function chooseRole(page: Page, email: string, role: string) {
    await page.getByTestId(`member-role-${email}`).click()
    const answered = page.waitForResponse(
        (r) => r.url().includes('/api/org/members/') && r.request().method() === 'PUT',
    )
    await page.getByRole('option', { name: role, exact: true }).click()
    expect((await answered).status()).toBe(200)
}

const MARISOL = 'marisol.vega@example.test'
const SAM = 'sam.rivera@example.test'
const DANA = 'dana.okoye@example.test'

test("an admin changes a member's role, and staff gets no control over an admin", async ({ page }) => {
    await signInAs(page, 'person-admin')
    // Dana's own row has no controls.
    await expect(page.getByTestId(`member-role-${DANA}`)).toHaveCount(0)
    await chooseRole(page, MARISOL, 'guest')
    await page.reload()
    await expect(page.getByTestId(`member-role-${MARISOL}`)).toHaveValue('guest')
    await chooseRole(page, MARISOL, 'member')
    await page.reload()
    await expect(page.getByTestId(`member-role-${MARISOL}`)).toHaveValue('member')

    await signInAs(page, 'person-staff')
    await expect(page.getByTestId(`member-role-${DANA}`)).toHaveCount(0)
    await expect(page.getByTestId(`member-remove-${DANA}`)).toHaveCount(0)
    await expect(page.getByTestId(`member-role-${MARISOL}`)).toBeVisible()
})

test('an admin invites an admin, then withdraws the invitation', async ({ page }) => {
    const invitee = `team-admin-${Date.now()}@example.test`
    await signInAs(page, 'person-admin')
    await page.getByTestId('invite-email').fill(invitee)
    await page.getByTestId('invite-role').click()
    await page.getByRole('option', { name: 'admin', exact: true }).click()
    await page.getByTestId('invite-submit').click()
    await expect(page.getByTestId(`invite-${invitee}`)).toContainText('admin')

    await page.getByTestId(`invite-revoke-${invitee}`).click()
    await page.getByTestId('confirm-action').click()
    await expect(page.getByTestId(`invite-${invitee}`)).toHaveCount(0)
})

test('an admin removes a member after confirming', async ({ page }) => {
    await signInAs(page, 'person-admin')
    await page.getByTestId(`member-remove-${SAM}`).click()
    await page.getByTestId('cancel-action').click()
    await expect(page.getByTestId(`member-${SAM}`)).toBeVisible()
    await page.getByTestId(`member-remove-${SAM}`).click()
    await page.getByTestId('confirm-action').click()
    await expect(page.getByTestId(`member-${SAM}`)).toHaveCount(0)
})

test('an admin renames the team, and the name is put back', async ({ page }) => {
    await signInAs(page, 'person-admin')
    const heading = page.getByRole('heading', { level: 1 })
    const original = (await heading.textContent()) ?? ''
    await page.getByTestId('rename-input').fill('Frontline Desk North')
    await page.getByTestId('rename-submit').click()
    await expect(heading).toHaveText('Frontline Desk North')

    // The simulated sign-in picker names the team as the rename left it, and says Dana is in more than one (#1360).
    await page.context().clearCookies()
    await page.goto('/en/signin')
    await expect(page.getByTestId('person-person-admin')).toContainText('Frontline Desk North')
    await expect(page.getByTestId('person-person-admin')).toContainText(/\+\d more team/)

    await signInAs(page, 'person-admin')
    await page.getByTestId('rename-input').fill(original)
    await page.getByTestId('rename-submit').click()
    await expect(heading).toHaveText(original)
})
