/**
 * The theme tokens a deployment may set (`params.ui.theme` in an app's `config/params.ts`), which `getTenantTheme`
 * (../theme.ts) reads: their shape, and the check of it. @sssb/cdk repeats the choices for synth, and its test holds
 * the two to each other.
 */

/** Mantine's own colours. Another name would make `MantineProvider` throw on every page. */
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
] as const

/** Mantine's radius tokens. */
export const THEME_RADIUS_CHOICES = ['xs', 'sm', 'md', 'lg', 'xl'] as const

export interface ThemeTokens {
    readonly primaryColor?: (typeof THEME_PRIMARY_COLOR_CHOICES)[number]
    readonly radius?: (typeof THEME_RADIUS_CHOICES)[number]
}

const CHOICES: Readonly<Record<keyof ThemeTokens, readonly string[]>> = {
    primaryColor: THEME_PRIMARY_COLOR_CHOICES,
    radius: THEME_RADIUS_CHOICES,
}

/** The tokens `value` sets (none when it is left out), or a thrown error naming what is wrong. */
export function parseThemeTokens(value: unknown): ThemeTokens {
    if (value === undefined) return {}
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error(`The deployment's theme tokens must be an object (got ${JSON.stringify(value)})`)
    }
    for (const [token, choice] of Object.entries(value)) {
        if (!Object.hasOwn(CHOICES, token)) {
            throw new Error(
                `The deployment's theme tokens have no ${token} (they are ${Object.keys(CHOICES).join(', ')})`,
            )
        }
        const choices = CHOICES[token as keyof ThemeTokens]
        if (choice !== undefined && !(typeof choice === 'string' && choices.includes(choice))) {
            throw new Error(
                `The deployment's theme token ${token} must be one of ${choices.join(', ')} (got ${JSON.stringify(choice)})`,
            )
        }
    }
    return value as ThemeTokens
}
