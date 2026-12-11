'use client'

import { Button, Stack } from '@mantine/core'
import { useTranslations } from 'next-intl'

/** A page the nav leads to, by the same name in both hosts. */
export type NavTarget = 'dashboard' | 'org' | 'personal-data'

/**
 * Router-agnostic primary nav shown to every signed-in user (ADR-0006): a column of links for the page frame's sidebar.
 * Each host gives a page its address through `hrefFor`, a server path from the frame glue and a hash route from the
 * static demo, which is the one line that differs between them. The frame puts it in its nav landmark.
 */
export function AppNav({
    hrefFor,
    showPersonalData = false,
}: {
    hrefFor: (target: NavTarget) => string
    /** The operators' personal-data page: offered only to the people who may use it. */
    showPersonalData?: boolean
}) {
    const t = useTranslations('nav')
    const item = (target: NavTarget, testId: string, label: string) => (
        <Button
            component="a"
            href={hrefFor(target)}
            variant="subtle"
            size="sm"
            justify="flex-start"
            data-testid={testId}
        >
            {label}
        </Button>
    )
    return (
        <Stack gap={4}>
            {item('dashboard', 'nav-dashboard', t('dashboard'))}
            {item('org', 'nav-org', t('org'))}
            {showPersonalData ? item('personal-data', 'nav-personal-data', t('personalData')) : null}
        </Stack>
    )
}
