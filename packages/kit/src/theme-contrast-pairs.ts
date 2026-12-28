import {
    defaultCssVariablesResolver,
    DEFAULT_THEME,
    getContrastColor,
    mergeMantineTheme,
    toRgba,
    type MantineTheme,
    type MantineThemeOverride,
} from '@mantine/core'
import { isParsableColour, themeTextOf, themeTextVariables } from './theme-text'
import { avatarColors, mainButtonVariantOf } from './theme-settings'

/**
 * The pairs of text and background SSSB judges a theme by, and their ratios: the workings of `themeContrastFailures`
 * (`./theme-contrast.ts`). The colours are the ones Mantine paints: the theme's variant resolver and the CSS variables
 * its provider writes, SSSB's provider's included, resolved to the values a browser would use. No Vitest, no seed and
 * nothing of the server's.
 */

/** One text over one background, named for the control and the state. */
export interface ContrastPair {
    control: string
    text: string
    background: string
}

/** A pair below its minimum, with its ratio. */
export interface ContrastFailure extends ContrastPair {
    ratio: number
    minimum: number
}

/** The theme `MantineProvider` builds from `override`. */
export function providerTheme(override: MantineThemeOverride): MantineTheme {
    return mergeMantineTheme(DEFAULT_THEME, override)
}

/** `value`, every `var(--name)` in it resolved from `variables` as a browser would, a translucent colour laid on `under`. */
function resolverOf(variables: Readonly<Record<string, string>>, under: string): (value: string) => string {
    const resolve = (value: string): string => {
        const match = /^var\((--[\w-]+)\)$/.exec(value.trim())
        if (match) {
            const next = variables[match[1]!]
            if (next === undefined) throw new Error(`No CSS variable ${match[1]} in the theme's provider`)
            return resolve(next)
        }
        // Mantine's `alpha()` of a colour held in a variable (a virtual colour's): the colour at 1 - N% over `under`.
        const mixed = /^color-mix\(in srgb, (var\(--[\w-]+\)), transparent ([\d.]+)%\)$/.exec(value.trim())
        if (mixed) {
            const { r, g, b } = toRgba(resolve(mixed[1]!))
            return resolve(`rgba(${r}, ${g}, ${b}, ${1 - Number(mixed[2]) / 100})`)
        }
        // Mantine's `luminance` reads anything it cannot parse as black, which would score a pair it never saw.
        if (!isParsableColour(value)) throw new Error(`Not a colour Mantine can measure: ${value}`)
        const { r, g, b, a } = toRgba(value)
        if (a >= 1) return value
        const base = toRgba(resolve(under))
        const mix = (top: number, bottom: number) => Math.round(top * a + bottom * (1 - a))
        return `rgb(${mix(r, base.r)}, ${mix(g, base.g)}, ${mix(b, base.b)})`
    }
    return resolve
}

/** The light scheme's CSS variables the provider writes for `theme`, with the stronger text where `more` is set. */
function providerVariables(theme: MantineTheme, more: boolean): Record<string, string> {
    const mantine = defaultCssVariablesResolver(theme)
    const sssb = themeTextVariables(theme)
    const variables: Record<string, string> = {
        ...mantine.variables,
        ...mantine.light,
        ...sssb.variables,
        ...sssb.light,
    }
    if (more) {
        const strong = themeTextVariables({
            ...theme,
            other: { ...theme.other, sssbText: { light: themeTextOf(theme).more } },
        })
        Object.assign(variables, strong.light)
    }
    return variables
}

/**
 * The theme's resolver's colours for `variant` in `color`, its hover text the resolver's `hoverColor` where it gives
 * one, as Mantine's button paints it. An answer without a text, a background or a hover is refused by name: Mantine
 * would paint nothing there. Null for one the check cannot measure.
 */
function variantColors(theme: MantineTheme, color: string, variant: string, autoContrast?: boolean) {
    const colors = theme.variantColorResolver({
        color,
        theme,
        variant,
        ...(autoContrast === undefined ? {} : { autoContrast }),
    })
    for (const part of ['color', 'background', 'hover'] as const) {
        if (typeof colors[part] !== 'string') {
            throw new Error(
                `The theme's variantColorResolver answers no ${part} for the variant "${variant}" in ${color}`,
            )
        }
    }
    const answer = {
        text: colors.color,
        hoverText: colors.hoverColor ?? colors.color,
        background: colors.background,
        hover: colors.hover,
    }
    // A value no colour can be read from (a gradient, `currentColor`) cannot be judged: the variant is left out in that
    // colour rather than failing every other proof of the theme.
    return Object.values(answer).every(isMeasurable) ? answer : null
}

/** Whether the check can read a colour from `value`: a colour, `transparent`, or a variable or mix it can resolve. */
function isMeasurable(value: string): boolean {
    const trimmed = value.trim()
    return (
        trimmed === 'transparent' ||
        /^var\(--[\w-]+\)$/.test(trimmed) ||
        /^color-mix\(in srgb, var\(--[\w-]+\), transparent [\d.]+%\)$/.test(trimmed) ||
        isParsableColour(trimmed)
    )
}

/** Text on a filled control: every colour's, at rest and on hover, and Mantine's contrast colour on the primary. */
export function filledPairs(theme: MantineTheme): ContrastPair[] {
    const resolve = resolverOf(providerVariables(theme, false), 'var(--mantine-color-body)')
    const pairs: ContrastPair[] = []
    for (const color of Object.keys(theme.colors)) {
        const filled = variantColors(theme, color, 'filled')
        if (!filled) continue
        const { text, hoverText, background, hover } = filled
        const named = color === theme.primaryColor ? `primary ${color}` : color
        pairs.push({ control: `filled ${named}`, text: resolve(text), background: resolve(background) })
        pairs.push({ control: `filled ${named}, hover`, text: resolve(hoverText), background: resolve(hover) })
    }
    const fill = resolve('var(--mantine-primary-color-filled)')
    const contrast = resolve(getContrastColor({ color: theme.primaryColor, theme }))
    // A button with no colour of its own takes its text from the resolver's filled answer for the primary colour, and
    // its fill from the primary's variables, which only the theme's own resolver keeps in step.
    const plain = variantColors(theme, theme.primaryColor, 'filled')
    if (plain) {
        pairs.push({ control: 'default button', text: resolve(plain.text), background: fill })
        pairs.push({
            control: 'default button, hover',
            text: resolve(plain.hoverText),
            background: resolve('var(--mantine-primary-color-filled-hover)'),
        })
    }
    pairs.push({ control: 'contrast colour on the primary', text: contrast, background: fill })
    pairs.push({
        control: 'primary contrast variable (a highlighted option)',
        text: resolve('var(--mantine-primary-color-contrast)'),
        background: fill,
    })
    return pairs
}

/** Text in a colour: a link, `c="<colour>"`, and an outline, light and subtle control at rest and on hover. */
export function textPairs(theme: MantineTheme, more = false): ContrastPair[] {
    const resolve = resolverOf(providerVariables(theme, more), 'var(--mantine-color-body)')
    const page = resolve('var(--mantine-color-body)')
    const pairs: ContrastPair[] = [
        { control: 'link', text: resolve('var(--mantine-color-anchor)'), background: page },
        { control: 'error text', text: resolve('var(--mantine-color-error)'), background: page },
    ]
    for (const color of Object.keys(theme.colors)) {
        pairs.push({ control: `text ${color}`, text: resolve(`var(--mantine-color-${color}-text)`), background: page })
        for (const variant of ['outline', 'light', 'subtle']) {
            const colors = variantColors(theme, color, variant)
            if (!colors) continue
            const { text, hoverText, background, hover } = colors
            const on = (fill: string) => (fill === 'transparent' ? page : resolve(fill))
            pairs.push({ control: `${variant} ${color}`, text: resolve(text), background: on(background) })
            pairs.push({ control: `${variant} ${color}, hover`, text: resolve(hoverText), background: on(hover) })
        }
    }
    return pairs
}

/**
 * The app's own variants (the conformance suite's `themeVariants`), as its resolver answers them in every colour: the text
 * on the variant's background at rest and on hover, a transparent one read as the page. Judged at 4.5:1, as Mantine's
 * filled controls are: their colours are the resolver's, which no contrast setting of SSSB's changes.
 */
export function appVariantPairs(theme: MantineTheme, variants: readonly string[]): ContrastPair[] {
    const resolve = resolverOf(providerVariables(theme, false), 'var(--mantine-color-body)')
    const page = resolve('var(--mantine-color-body)')
    const on = (fill: string) => (fill === 'transparent' ? page : resolve(fill))
    const pairs: ContrastPair[] = []
    for (const variant of variants) {
        for (const color of Object.keys(theme.colors)) {
            const colors = variantColors(theme, color, variant)
            if (!colors) continue
            const { text, hoverText, background, hover } = colors
            pairs.push({ control: `${variant} ${color}`, text: resolve(text), background: on(background) })
            pairs.push({ control: `${variant} ${color}, hover`, text: resolve(hoverText), background: on(hover) })
        }
    }
    return pairs
}

/** The colour settings the theme gives every `Button` by default, which one with none of its own takes. */
function buttonDefaults(theme: MantineTheme): { color?: string; autoContrast?: boolean } {
    const declared: unknown = theme.components['Button']?.defaultProps
    const props: unknown = typeof declared === 'function' ? declared(theme) : declared
    return (props ?? {}) as { color?: string; autoContrast?: boolean }
}

/**
 * SSSB's main buttons, where the theme names their variant (`other.sssbMainButtonVariant`): the resolver's answer in the
 * colour those buttons take (the primary, or the theme's default `color` for `Button`). The variant has to be one the
 * check can judge, so an app that names one
 * gets a verdict on it rather than silence: a resolver that answers nothing for it, or a fill no colour can be read from
 * (a gradient, `currentColor`), is an error.
 */
export function mainButtonPairs(theme: MantineTheme): ContrastPair[] {
    const variant = mainButtonVariantOf(theme)
    if (variant === undefined) return []
    const named = `other.sssbMainButtonVariant "${variant}"`
    let colors: ReturnType<typeof variantColors>
    try {
        const { color = theme.primaryColor, autoContrast } = buttonDefaults(theme)
        colors = variantColors(theme, color, variant, autoContrast)
    } catch (error) {
        const why = (error as Error).message
        throw new Error(
            `${named}: ${why}. The check judges a variant through the theme's variantColorResolver, so pass the app's ` +
                'themeFunctions with it.',
            { cause: error },
        )
    }
    if (!colors) throw new Error(`${named}: the check cannot measure its colours (a gradient, or currentColor?)`)
    const resolve = resolverOf(providerVariables(theme, false), 'var(--mantine-color-body)')
    const page = resolve('var(--mantine-color-body)')
    const on = (fill: string) => (fill === 'transparent' ? page : resolve(fill))
    const { text, hoverText, background, hover } = colors
    return [
        { control: `main button (${variant})`, text: resolve(text), background: on(background) },
        { control: `main button (${variant}), hover`, text: resolve(hoverText), background: on(hover) },
    ]
}

/** The initials in the user menu on their fill (`other.sssbAvatar`, or SSSB's near-black), as a filled control. */
export function avatarPairs(theme: MantineTheme): ContrastPair[] {
    const resolve = resolverOf(providerVariables(theme, false), 'var(--mantine-color-body)')
    try {
        const { color, background } = avatarColors(theme)
        return [{ control: 'user menu initials', text: resolve(color), background: resolve(background) }]
    } catch (error) {
        // A shade Mantine has none of (`grape.10`) or a value it cannot measure: say which setting holds it.
        throw new Error(`other.sssbAvatar: ${(error as Error).message}`, { cause: error })
    }
}
