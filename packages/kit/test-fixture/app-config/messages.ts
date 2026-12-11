import type { MessageTree } from '@sssb/kit/i18n/messages'

/**
 * The APP's i18n registration (the seam side of @sssb/kit/i18n/namespaces.ts, ADR-0012). The catalogs are
 * physically split: the framework owns FRAMEWORK_NAMESPACES in `packages/kit/src/i18n/messages/*.json`;
 * this fixture owns APP_NAMESPACES in `../messages/*.json`. Together they partition the composed catalog
 * (disjoint + exhaustive) — which is exactly what the conformance suite's `i18n-partition` check (@sssb/kit/testing) checks, and it runs
 * against this seam as well as against every real app's. The catalog also overrides one framework message,
 * `personalData.sections.notifications.title`, which the request config's and the personal-data archive's tests read.
 *
 * `appNotifications` is not decoration: @sssb/kit/core/notifications.ts declares that an APP-registered
 * notification kind's copy lives in that namespace of the APP's catalog, so registering `docket.flagged`
 * in ./notifications.ts obliges this half to carry its four keys. `personalDataSections` labels the sections of a
 * person's copy of their data that ./personal-data.ts names (`personalDataSections.<section>.title` and `.description`).
 */
export const APP_NAMESPACES = [
    'appNotifications',
    'auditActions',
    'auditGroups',
    'fixture',
    'personalDataSections',
] as const

/**
 * The fixture's catalog for one locale. Framework code (the next-intl request config, the parity tests)
 * reaches the app's messages ONLY through this loader — the seam's one message door.
 */
export async function loadAppMessages(locale: string): Promise<MessageTree> {
    return (await import(`../messages/${locale}.json`)).default as MessageTree
}
