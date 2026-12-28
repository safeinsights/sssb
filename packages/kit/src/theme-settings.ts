import { getThemeColor, type MantineTheme } from '@mantine/core'

/**
 * SSSB's own settings on a theme, beside Mantine's: plain data under `other`, set by an app in the identity seam's
 * `themeOverride`, so they cross from a server layout to the client provider and reach the static demo too. Read here by
 * the components that paint them and by the contrast judgement (`./theme-contrast.ts`), so both mean the same colour.
 * No seed, no React.
 */

/**
 * `other.sssbMainButtonVariant`: the Mantine `variant` of SSSB's main buttons (the ones filled in the theme's colour),
 * for an app whose own main buttons are a variant its `variantColorResolver` paints. `undefined` when unset, which
 * leaves a button as Mantine draws it, the theme's own default props for `Button` included.
 */
export function mainButtonVariantOf(theme: Pick<MantineTheme, 'other'>): string | undefined {
    const variant = (theme.other as { sssbMainButtonVariant?: unknown } | undefined)?.sssbMainButtonVariant
    return typeof variant === 'string' && variant !== '' ? variant : undefined
}

/**
 * The fill and the text of the initials in the user menu. `other.sssbAvatar` is the fill: a CSS colour, or one of the
 * theme's as Mantine names them (`'grape'`, its filled shade, or `'grape.9'`). Unset, it is a near-black neutral. The
 * initials are white either way, so the fill has to carry white text, which the contrast check holds it to.
 */
export function avatarColors(theme: MantineTheme): { color: string; background: string } {
    const fill = (theme.other as { sssbAvatar?: unknown } | undefined)?.sssbAvatar
    return {
        color: '#fff',
        background:
            typeof fill === 'string' && fill !== '' ? getThemeColor(fill, theme) : 'var(--mantine-color-dark-6)',
    }
}
