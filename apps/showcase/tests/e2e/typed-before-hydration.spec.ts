import { expect, test, type Locator, type Page } from '@playwright/test'
import { welcome } from '../catalog'
import { signInAs } from './support/people'

/**
 * What a person types into a page's fields before React has hydrated it is still there afterwards, and the form knows
 * it (safeinsights/sssb#1214; `ThemeProvider`'s `KeepTypedText`). Made certain rather than likely: the page's scripts
 * are held back until the field is filled. A slow connection does the same.
 */
async function typeBeforeHydration(page: Page, path: string, type: () => Promise<void>): Promise<void> {
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/_next/static/**/*.js*', async (route) => {
        await released
        await route.continue()
    })
    await page.goto(path, { waitUntil: 'commit' })
    await type()
    release()
    // The Simulator stamps its pill from an effect, so the page has hydrated by then.
    await page.locator('[data-testid="simulator-pill"][data-hydrated]').waitFor()
}

test('the form on the home page', async ({ page }) => {
    const copy = welcome('en')
    const name = page.getByLabel(copy.nameLabel)
    await typeBeforeHydration(page, '/en', () => name.fill('ada'))
    await page.getByRole('button', { name: copy.greetButton }).click()
    await expect(page.getByTestId('greeting')).toHaveText(copy.greeting.replace('{name}', 'Ada'))
    await expect(name).toHaveValue('ada')
})

test('the caret stays where the person had it', async ({ page }) => {
    const name = page.getByLabel(welcome('en').nameLabel)
    await typeBeforeHydration(page, '/en', async () => {
        await name.fill('da')
        // Not Home, which moves no caret in Safari on a Mac.
        await name.press('ArrowLeft')
        await name.press('ArrowLeft')
        expect(await name.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(0)
    })
    await page.keyboard.type('A')
    await expect(name).toHaveValue('Ada')
})

/** The fields of the signed-in pages: where each is, and what is enabled only once the form knows its text. */
const FIELDS: [string, string, (page: Page) => Locator, (page: Page) => Locator | null][] = [
    ['a ticket', '/en/dashboard', (p) => p.getByTestId('ticket-input'), (p) => p.getByTestId('ticket-add')],
    [
        'a personal token',
        '/en/profile',
        (p) => p.getByTestId('personal-tokens-form').getByRole('textbox'),
        (p) => p.getByTestId('personal-tokens-create'),
    ],
    ['the profile name', '/en/profile', (p) => p.getByTestId('profile-name'), () => null],
    ['an invitation', '/en/org', (p) => p.getByTestId('invite-email'), () => null],
    ['the team name', '/en/org', (p) => p.getByTestId('rename-input'), () => null],
    ['a webhook endpoint', '/en/org', (p) => p.getByTestId('webhook-url'), () => null],
]
for (const [what, path, field, submit] of FIELDS) {
    test(`${what}, on ${path}`, async ({ page }) => {
        await signInAs(page, 'person-admin')
        const typed = 'typed.early@example.test'
        await typeBeforeHydration(page, path, () => field(page).fill(typed))
        const button = submit(page)
        if (button) await expect(button).toBeEnabled()
        // One more key: a form that did not know the text would put back its own, with the key alone or without it.
        await field(page).press('End')
        await field(page).pressSequentially('!')
        await expect(field(page)).toHaveValue(`${typed}!`)
    })
}
