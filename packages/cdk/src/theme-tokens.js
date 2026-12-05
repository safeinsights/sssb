// @ts-check

/**
 * The theme tokens an app's `params.ui.theme` may set (@sssb/kit's `core/theme-tokens.ts`, which `getTenantTheme`
 * checks them with; this package's test checks the choices agree, through the framework each app resolves). The theme is
 * built into the app, so the construct sets nothing: it refuses at synth what the app would throw on at every page.
 */
export const THEME_PRIMARY_COLOR_CHOICES = [
    'dark',
    'gray',
    'red',
    'pink',
    'grape',
    'violet',
    'indigo',
    'blue',
    'cyan',
    'teal',
    'green',
    'lime',
    'yellow',
    'orange',
]
export const THEME_RADIUS_CHOICES = ['xs', 'sm', 'md', 'lg', 'xl']

const CHOICES = { primaryColor: THEME_PRIMARY_COLOR_CHOICES, radius: THEME_RADIUS_CHOICES }

/**
 * Throws, naming what is wrong, unless `params.ui.theme` is left out or sets only known tokens to known choices.
 * @param {unknown} ui the app's `params.ui`
 */
export function assertUiTheme(ui) {
    if (ui === undefined) return
    if (typeof ui !== 'object' || ui === null || Array.isArray(ui)) {
        throw new Error(`SssbApp: params.ui must be an object (got ${JSON.stringify(ui)})`)
    }
    const theme = /** @type {Record<string, unknown>} */ (ui)['theme']
    if (theme === undefined) return
    if (typeof theme !== 'object' || theme === null || Array.isArray(theme)) {
        throw new Error(`SssbApp: params.ui.theme must be an object (got ${JSON.stringify(theme)})`)
    }
    for (const [token, choice] of Object.entries(theme)) {
        if (!Object.hasOwn(CHOICES, token)) {
            throw new Error(`SssbApp: params.ui.theme has no ${token} (it takes ${Object.keys(CHOICES).join(', ')})`)
        }
        const choices = CHOICES[/** @type {keyof typeof CHOICES} */ (token)]
        if (choice !== undefined && !(typeof choice === 'string' && choices.includes(choice))) {
            throw new Error(
                `SssbApp: params.ui.theme.${token} must be ${choices.join(', ')} (got ${JSON.stringify(choice)})`,
            )
        }
    }
}
