import { MantineProvider, type MantineThemeOverride } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { AgreementGate } from './agreements/agreement-gate'
import { AcceptInviteScreen } from './auth/accept-invite-screen'
import { AccountRefused } from './auth/account-refused'
import { SecondFactorStep } from './auth/second-factor-step'
import { OrgTimeZoneCard } from './time-zone'
import { ScreenLayout } from './screen-layout'

// SSSB's main buttons, the ones filled in the theme's colour, take the variant the theme names
// (`other.sssbMainButtonVariant`, safeinsights/sssb#1247); the sign-in and invitation forms' take a screen's
// `primaryButton` part too. With neither set they are drawn as Mantine draws a button.

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    document.body.replaceChildren()
})

async function render(ui: ReactNode, theme?: MantineThemeOverride): Promise<void> {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider {...(theme ? { theme } : {})}>{ui}</MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
}

const named: MantineThemeOverride = { other: { sssbMainButtonVariant: 'cta' } }

const buttonByTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
const submitButton = () => document.querySelector<HTMLElement>('button[type="submit"]')!

const surfaces: ReadonlyArray<{ name: string; ui: ReactNode; button: () => HTMLElement; part: boolean }> = [
    {
        name: 'the second-factor step of sign-in',
        ui: (
            <SecondFactorStep
                factors={[{ kind: 'authenticator' }]}
                onSend={async () => true}
                onVerify={async () => false}
                onBack={() => {}}
            />
        ),
        button: submitButton,
        part: true,
    },
    {
        name: 'accepting an invitation',
        ui: (
            <AcceptInviteScreen
                state={{ kind: 'valid', inviteId: 'i', orgName: 'Depot', role: 'member', email: 'a@example.test' }}
                onAccept={async () => {}}
                onSignIn={() => {}}
            />
        ),
        button: () => buttonByTestId('accept-submit'),
        part: true,
    },
    {
        name: 'a refused sign-in',
        ui: <AccountRefused onSignOut={() => {}} />,
        button: () => buttonByTestId('account-refused-signout'),
        part: true,
    },
    {
        name: 'the agreements gate',
        ui: (
            <AgreementGate
                agreement={{ id: 'a', kind: 'terms', version: 1, title: 'Terms', bodyMd: 'Body' } as never}
                onAccept={async () => {}}
            />
        ),
        button: () => buttonByTestId('agreement-accept'),
        part: false,
    },
    {
        name: "the team's time zone card",
        ui: <OrgTimeZoneCard initial={null} onSave={async () => {}} />,
        button: () => buttonByTestId('org-time-zone-save'),
        part: false,
    },
]

describe("SSSB's main buttons (safeinsights/sssb#1247)", () => {
    it.each(surfaces)("takes the theme's main button variant: $name", async ({ ui, button }) => {
        await render(ui, named)
        expect(button().getAttribute('data-variant')).toBe('cta')
    })

    it.each(surfaces)('names no variant where the theme names none: $name', async ({ ui, button }) => {
        await render(ui)
        expect(button().getAttribute('data-variant')).toBeNull()
    })

    it.each(surfaces.filter((surface) => surface.part))(
        "takes a screen layout's primaryButton part: $name",
        async ({ ui, button }) => {
            await render(
                <ScreenLayout classNames={{ primaryButton: 'brand' }} styles={{ button: { letterSpacing: '1px' } }}>
                    {ui}
                </ScreenLayout>,
            )
            expect(button().getAttribute('data-part')).toBe('button primaryButton')
            expect(button().classList.contains('brand')).toBe(true)
            expect(button().style.letterSpacing).toBe('1px')
        },
    )
})

/** Every `.tsx` under `dir` that draws the product: no test, story, simulator, tour or demo stand-in. */
function productScreens(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const file = path.join(dir, entry.name)
        if (entry.isDirectory()) return /^(simulator|tour|demo-fill)$/.test(entry.name) ? [] : productScreens(file)
        return /\.tsx$/.test(entry.name) && !/\.(test|stories)\.tsx$/.test(entry.name) ? [file] : []
    })
}

/** Whether `element`, a `Button`, is filled in the theme's colour and does not take the main button variant. */
function missesTheVariant(element: ts.JsxOpeningLikeElement, source: ts.SourceFile): boolean {
    const attributes = element.attributes.properties
    const named = (name: string) =>
        attributes.find(
            (attribute): attribute is ts.JsxAttribute =>
                ts.isJsxAttribute(attribute) && attribute.name.getText(source) === name,
        )
    // A colour of its own (a destructive or a quiet button) is not the theme's.
    if (named('color')) return false
    // The variant arrives in a spread: the main button's props, or a part whose weight can be primary.
    const spread = attributes.some(
        (attribute) =>
            ts.isJsxSpreadAttribute(attribute) &&
            /\.\.\.mainButton\b|\.button\([^)]*'primary'/.test(attribute.getText(source)),
    )
    if (spread) return false
    const variant = named('variant')?.initializer?.getText(source)
    if (variant === undefined) return true
    return /'filled'|"filled"/.test(variant)
}

describe('the sources', () => {
    const root = path.resolve(import.meta.dirname, '..')
    const files = ['components', 'adapters/real', 'demo-static'].flatMap((dir) => productScreens(path.join(root, dir)))

    it('give every filled button in the theme colour the main button variant', () => {
        const missing: string[] = []
        let buttons = 0
        for (const file of files) {
            const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
            const visit = (node: ts.Node): void => {
                if (
                    (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
                    node.tagName.getText(source) === 'Button'
                ) {
                    buttons += 1
                    if (missesTheVariant(node, source)) {
                        const { line } = source.getLineAndCharacterOfPosition(node.getStart())
                        missing.push(`${path.relative(root, file)}:${line + 1}`)
                    }
                }
                ts.forEachChild(node, visit)
            }
            visit(source)
        }
        expect(buttons).toBeGreaterThan(50)
        expect(
            missing,
            "a main button takes `{...useMainButtonProps()}` or the screen's `button('primary')` part",
        ).toEqual([])
    })
})
