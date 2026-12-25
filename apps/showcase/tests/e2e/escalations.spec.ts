import { expect, test, type Page } from '@playwright/test'
import { openSimulatorPanel } from './support/simulator'
import { pickOrg } from './support/org-switcher'
import { untilNewDocument } from './support/new-document'
import { reachDashboard, signInAs } from './support/people'
import { coldRoute } from './support/budgets'

/**
 * Cross-org escalations, end to end. An escalation is TWO-SIDED: the org that raised it sees it under
 * "sent", the org it's addressed to sees the SAME row under "received". The requester may withdraw an
 * open escalation; the responder may accept/reject — but only an org MANAGER may respond (the demoable
 * asymmetry: a platform member sees the escalation but can't decide it, and a forced POST 404s, as a missing id does).
 * A bystander tenant sees nothing and a forced POST 404s. All backed by real routes + RLS on pglite.
 */

/**
 * Switch org (team) within the same tenant via the header OrgSwitcher; the switch reloads the page.
 * `pickOrg` returns once the switcher shows that org, which only the new document can do when the org
 * changed, so the card check below is about the switched page and not the one being torn down.
 */
async function switchOrg(page: Page, slug: string) {
    await pickOrg(page, slug)
    await expect(page.getByTestId('escalations-card')).toBeVisible()
}

/**
 * Switch to another person MID-SESSION via Simulator People (a real server-side session switch in
 * simulated mode) — re-visiting /signin while already authenticated just bounces to the dashboard, so
 * this is how the tenancy suite crosses people too. Lands on the dashboard deterministically.
 *
 * The switch is a full document load, and nothing the page shows can be awaited in its place: Dana and
 * Sam are in the SAME tenant, so `active-tenant` reads the same before and after, and in these tests the
 * URL is already `/dashboard`. Waiting on those let this helper return while Dana's page was still up — the next
 * steps then ran as Dana and the "member is read-only" assertions saw her manager buttons. So it waits
 * for a new document, and the identity is asserted on it: `signed-in-as` names who the session is.
 */
async function switchPerson(page: Page, personId: string, personName: string, expectedTenant: string) {
    await openSimulatorPanel(page)
    await untilNewDocument(page, () => page.getByTestId(`people-${personId}`).click())
    // The switch lands on the person's remembered route (/dashboard, /org or /profile); get to the dashboard.
    await reachDashboard(page)
    await expect(page.getByTestId('signed-in-as')).toContainText(personName)
    await expect(page.getByTestId('active-tenant')).toHaveText(expectedTenant)
    await expect(page.getByTestId('escalations-card')).toBeVisible()
}

/**
 * Raise an escalation to `targetName`, hydration-safe (fill until the create button enables).
 *
 * Every step inside the retry loop carries its own short timeout. A bare `click()` has none, so a step
 * that can never succeed on the page it is stuck on — the option is not in a dropdown that never opened,
 * the page was reloaded under it — blocks until the TEST timeout (60s here), and `toPass` never gets to run its
 * next attempt: the retry loop exists to retry, which a step that does not throw cannot let it do. The
 * trigger TOGGLES the dropdown, so it is only clicked when the option is not already on screen.
 */
async function createRequest(page: Page, targetName: string, subject: string, body: string) {
    const option = page.getByRole('option', { name: targetName })
    await expect(async () => {
        if (!(await option.isVisible())) await page.getByTestId('escalation-target').click({ timeout: 2_000 })
        await option.click({ timeout: 2_000 })
        await page.getByTestId('escalation-subject').fill(subject, { timeout: 2_000 })
        await page.getByTestId('escalation-body').fill(body, { timeout: 2_000 })
        await expect(page.getByTestId('escalation-create')).toBeEnabled({ timeout: 1_000 })
    }).toPass({ timeout: coldRoute(45_000) })
    await page.getByTestId('escalation-create').click()
    await expect(page.getByTestId('escalations-sent-list')).toContainText(subject)
}

/** The server-side id of an escalation, found by its subject on the given side (sent|received). */
async function escalationId(page: Page, side: 'sent' | 'received', subject: string): Promise<string> {
    const data = (await page.request.get('/api/escalations').then((r) => r.json())) as {
        sent: { id: string; subject: string }[]
        received: { id: string; subject: string }[]
    }
    const found = data[side].find((r) => r.subject === subject)
    expect(found, `escalation "${subject}" on ${side}`).toBeTruthy()
    return found!.id
}

test('an escalation is two-sided: frontline sends, a platform manager accepts, requester goes read-only', async ({
    page,
}) => {
    const subject = `req-${Date.now()}`

    // Dana (admin of both Northwind teams) raises an escalation from frontline to platform.
    await signInAs(page, 'person-admin')
    await switchOrg(page, 'frontline')
    await createRequest(page, 'Platform Team', subject, 'please collaborate')

    const id = await escalationId(page, 'sent', subject)
    // Sent, Open, and withdrawable by the requester.
    await expect(page.getByTestId(`escalation-sent-${id}`)).toContainText('Open')
    await expect(page.getByTestId(`escalation-cancel-${id}`)).toBeVisible()

    // As platform (Dana is a manager there too), the SAME row appears under "received" with a decision.
    await switchOrg(page, 'platform')
    await expect(page.getByTestId(`escalation-received-${id}`)).toBeVisible()
    await expect(page.getByTestId(`escalation-accept-${id}`)).toBeVisible()
    await expect(page.getByTestId(`escalation-reject-${id}`)).toBeVisible()
    await page.getByTestId(`escalation-accept-${id}`).click()
    await expect(page.getByTestId(`escalation-received-${id}`)).toContainText('Accepted')

    // The escalation is now terminal — a second decision (forced POST) is a 409, not a silent overwrite.
    const again = await page.request.post(`/api/escalations/${id}/respond`, { data: { decision: 'accept' } })
    expect(again.status()).toBe(409)

    // Back in frontline, the requester sees it Accepted and can no longer withdraw it.
    await switchOrg(page, 'frontline')
    await expect(page.getByTestId(`escalation-sent-${id}`)).toContainText('Accepted')
    await expect(page.getByTestId(`escalation-cancel-${id}`)).toHaveCount(0)
})

test('a platform MEMBER sees the escalation read-only and a forced respond 404s, as for a missing id', async ({
    page,
}) => {
    const subject = `member-${Date.now()}`

    // Dana raises frontline -> platform.
    await signInAs(page, 'person-admin')
    await switchOrg(page, 'frontline')
    await createRequest(page, 'Platform Team', subject, 'body')
    const id = await escalationId(page, 'sent', subject)

    // Sam is a plain MEMBER of platform: he can read the received escalation but gets no accept/reject.
    await switchPerson(page, 'person-staff', 'Sam Rivera', 'Northwind Support')
    await switchOrg(page, 'platform')
    await expect(page.getByTestId(`escalation-received-${id}`)).toBeVisible()
    await expect(page.getByTestId(`escalation-accept-${id}`)).toHaveCount(0)
    await expect(page.getByTestId(`escalation-reject-${id}`)).toHaveCount(0)

    // Bypassing the missing UI: a raw respond POST (Sam's session) is refused, and with the answer a missing id gets,
    // so a denial never tells anyone that the id exists (safeinsights/sssb#137).
    const forced = await page.request.post(`/api/escalations/${id}/respond`, { data: { decision: 'accept' } })
    const missing = await page.request.post(`/api/escalations/${crypto.randomUUID()}/respond`, {
        data: { decision: 'accept' },
    })
    expect(forced.status()).toBe(404)
    expect([forced.status(), await forced.json()]).toEqual([missing.status(), await missing.json()])
    // And the refusal decided nothing: read back from the server, the escalation is still open.
    const listed = await page.request.get('/api/escalations')
    const { received } = (await listed.json()) as { received: Array<{ id: string; status: string }> }
    expect(received.find((row) => row.id === id)?.status).toBe('open')
})

test('a bystander tenant cannot see the escalation and a forced respond 404s', async ({ page }) => {
    const subject = `bystander-${Date.now()}`

    await signInAs(page, 'person-admin')
    await switchOrg(page, 'frontline')
    await createRequest(page, 'Platform Team', subject, 'body')
    const id = await escalationId(page, 'sent', subject)

    // Gale lives in a different tenant (pinebrook): the Northwind escalation is invisible to her.
    await switchPerson(page, 'person-guest', 'Gale Bennett', 'Pinebrook Desk')
    await expect(page.getByTestId('escalations-card')).not.toContainText(subject)

    // A forced respond on the Northwind escalation id is indistinguishable from a missing one (404).
    const forced = await page.request.post(`/api/escalations/${id}/respond`, { data: { decision: 'accept' } })
    expect(forced.status()).toBe(404)
})

test('the requester withdraws an open escalation, which the responder can then no longer decide', async ({ page }) => {
    const subject = `withdrawn-${Date.now()}`

    await signInAs(page, 'person-admin')
    await switchOrg(page, 'frontline')
    await createRequest(page, 'Platform Team', subject, 'body')
    const id = await escalationId(page, 'sent', subject)

    await page.getByTestId(`escalation-cancel-${id}`).click()
    await expect(page.getByTestId(`escalation-status-${id}`)).toHaveText('Withdrawn')
    await expect(page.getByTestId(`escalation-cancel-${id}`)).toHaveCount(0)

    // Kept on the other side, decided: no buttons, and a forced decision is refused.
    await switchOrg(page, 'platform')
    await expect(page.getByTestId(`escalation-received-${id}`)).toContainText('Withdrawn')
    await expect(page.getByTestId(`escalation-accept-${id}`)).toHaveCount(0)
    const late = await page.request.post(`/api/escalations/${id}/respond`, { data: { decision: 'accept' } })
    expect(late.status()).toBe(409)
})
