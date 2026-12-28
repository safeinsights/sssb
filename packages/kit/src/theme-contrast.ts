import type { MantineThemeOverride } from '@mantine/core'
import {
    appVariantPairs,
    avatarPairs,
    filledPairs,
    mainButtonPairs,
    providerTheme,
    textPairs,
    type ContrastFailure,
    type ContrastPair,
} from './theme-contrast-pairs'
import { withThemeFunctions } from './theme-functions'
import { AA_TEXT, AAA_TEXT, contrastRatio } from './theme-text'

/**
 * SSSB's contrast judgement of a theme, as a plain function (safeinsights/sssb#1247): the conformance suite's
 * `theme-contrast` check calls it, and so can a tool or a script that builds a brand. It loads without Vitest, and
 * reads no seed, seam or server code.
 */

export type { ContrastFailure } from './theme-contrast-pairs'

/** The app's theme functions and variants, as the conformance suite takes them (`conformanceSuite`'s options). */
export interface ThemeContrastOptions {
    /** The parts of the theme that are functions (a `variantColorResolver`), merged as SSSB's provider merges them. */
    themeFunctions?: MantineThemeOverride | undefined
    /** The app's own variants, judged in every colour. */
    themeVariants?: readonly string[] | undefined
}

/**
 * The most any text reaches on `background`, black's or white's. Under more contrast a text's minimum is 7:1 or this,
 * whichever is lower: Mantine's mid-grey hover for a light `dark` control (its shade 2) gives black 5.46:1.
 */
function bestOn(background: string): number {
    return Math.max(contrastRatio('#000000', background), contrastRatio('#ffffff', background))
}

/**
 * The pairs of text and background in `theme` that fall short in the light scheme, none when it passes: 4.5:1 on filled
 * controls (the user menu's initials and a named main button variant included) and as link, outline, light and subtle
 * text, and 7:1 for text where the reader's system asks for more contrast, those named `… (more contrast)`. `theme` is
 * the one the app renders, as `getTenantTheme` (`@sssb/kit/theme`) returns it: a bare override is judged over
 * Mantine's defaults alone, without the settings of SSSB's theme that make those pass.
 *
 * Throws, rather than passing, on a palette or setting colour Mantine cannot measure, a main button variant it cannot
 * read colours for, and a variant the theme's `variantColorResolver` answers nothing for. Any other variant whose answer
 * is no colour (a gradient) is left out in that colour.
 */
export function themeContrastFailures(
    theme: MantineThemeOverride,
    { themeFunctions, themeVariants = [] }: ThemeContrastOptions = {},
): ContrastFailure[] {
    const built = providerTheme(withThemeFunctions(theme, themeFunctions))
    const checked: [ContrastPair[], number][] = [
        [filledPairs(built), AA_TEXT],
        [mainButtonPairs(built), AA_TEXT],
        [avatarPairs(built), AA_TEXT],
        [appVariantPairs(built, themeVariants), AA_TEXT],
        [textPairs(built), AA_TEXT],
        [textPairs(built, true).map((pair) => ({ ...pair, control: `${pair.control} (more contrast)` })), AAA_TEXT],
    ]
    return checked.flatMap(([pairs, target]) =>
        pairs
            .map((pair) => ({
                ...pair,
                minimum: target === AAA_TEXT ? Math.min(target, Number(bestOn(pair.background).toFixed(2))) : target,
                ratio: Number(contrastRatio(pair.text, pair.background).toFixed(2)),
            }))
            .filter((pair) => pair.ratio < pair.minimum),
    )
}
