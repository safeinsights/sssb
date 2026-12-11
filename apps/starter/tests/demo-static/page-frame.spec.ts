import path from 'node:path'
import { test } from '@playwright/test'
import { expectPageFrame, expectTeamLink } from '../page-frame'

/**
 * The page frame (`src/components/app-frame.tsx`) around a signed-in page, as the static demo renders it through
 * `DemoShell`'s `frame`. The server's spec of the same name checks the same parts, through the same `expectPageFrame`.
 */
const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

test('the page frame shows the product, the tenant, the nav and the user menu, and no bell, and its nav reaches the team', async ({
    page,
}) => {
    await page.goto(indexUrl)
    await page.getByTestId('dashboard-link').click()
    await page.getByTestId('person-person-owner').click()
    await expectPageFrame(page)
    await expectTeamLink(page)
})
