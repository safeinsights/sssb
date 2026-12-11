/**
 * The framework half of the i18n catalog, and the merge that composes it with the app's half
 * (ADR-0012). The catalogs are PHYSICALLY split along the namespace partition:
 * `packages/kit/src/i18n/messages/*.json` holds the FRAMEWORK_NAMESPACES, the host app's
 * `messages/*.json` holds APP_NAMESPACES, and every load site composes the two with `composeMessages`.
 *
 * An app's catalog may also hold a framework namespace, with keys the framework's catalog already has: an override
 * of the framework's copy (safeinsights/sssb#517). The conformance suite's `i18n-partition` check holds an override
 * to a key that exists, in every locale, with no argument or tag the framework does not pass.
 *
 * The load sites, one composition: the Next request config (`./request.ts`, through `./load.ts`), and with it every
 * email; a person's copy of their data (`../server-lib/personal-data-archive.ts`, also through `./load.ts`); each
 * app's static demo (`src/demo-static/messages.ts`) and the showcase's component workshop (`.ladle/components.tsx`);
 * and the conformance checks that prove en/es parity over the COMPOSED tree.
 */

/** A next-intl message catalog: nested namespaces of ICU strings. */
export type MessageTree = { [key: string]: string | MessageTree }

/** Deep-merge catalogs, later trees winning per leaf. Compose a framework and an app catalog with `composeMessages`. */
export function mergeMessages(...trees: MessageTree[]): MessageTree {
    const out: MessageTree = {}
    for (const tree of trees) {
        for (const [key, value] of Object.entries(tree)) {
            const existing = out[key]
            out[key] =
                typeof value === 'object' && typeof existing === 'object' ? mergeMessages(existing, value) : value
        }
    }
    return out
}

/**
 * The catalog a person is served: the framework's, with the app's over it, so an app's key wins over the
 * framework's per leaf. Named halves, so no load site can put them in the other order.
 */
export function composeMessages(halves: { framework: MessageTree; app: MessageTree }): MessageTree {
    return mergeMessages(halves.framework, halves.app)
}

/** The framework catalog for one locale (dynamic so each locale stays its own chunk). */
export async function loadFrameworkMessages(locale: string): Promise<MessageTree> {
    return (await import(`./messages/${locale}.json`)).default as MessageTree
}
