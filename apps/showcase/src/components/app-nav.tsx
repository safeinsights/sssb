'use client'

import { Button, Stack } from '@mantine/core'
import { useTranslations } from 'next-intl'

/** A page the nav leads to, the same path in both hosts: each host's glue turns it into its own navigation. */
export type NavTarget = 'dashboard' | 'org' | 'personal-data'

/**
 * Router-agnostic primary nav shown to every signed-in user (ADR-0006), as a column for the page frame's sidebar. It
 * names pages by path and navigates through `onNavigate`, which the server's frame glue answers with a page load and
 * the static demo with a hash route: the one line that differs between the hosts.
 */
export function AppNav({
    onNavigate,
    showPersonalData = false,
}: {
    onNavigate: (target: NavTarget) => void
    /** The operators' personal-data page: offered only to the people who may use it. */
    showPersonalData?: boolean
}) {
    const t = useTranslations('nav')
    const item = (target: NavTarget, testId: string, label: string) => (
        <Button variant="subtle" size="sm" justify="flex-start" data-testid={testId} onClick={() => onNavigate(target)}>
            {label}
        </Button>
    )
    return (
        <Stack gap={4} component="nav" aria-label={t('label')}>
            {item('dashboard', 'nav-dashboard', t('dashboard'))}
            {item('org', 'nav-org', t('org'))}
            {showPersonalData ? item('personal-data', 'nav-personal-data', t('personalData')) : null}
        </Stack>
    )
}
