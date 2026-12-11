'use client'

import { Button, Group } from '@mantine/core'
import { useTranslations } from 'next-intl'

/** A page the nav leads to, by the same name in both hosts. */
export type NavTarget = 'dashboard' | 'org'

/**
 * Router-agnostic primary nav (ADR-0006), shown in the page frame's header: links to the dashboard and the team. Each
 * host gives a page its address through `hrefFor`, a server path from the frame glue and a hash route from the static
 * demo, which is the one line that differs between them.
 */
export function AppNav({ hrefFor }: { hrefFor: (target: NavTarget) => string }) {
    const t = useTranslations('nav')
    return (
        <Group component="nav" aria-label={t('label')} gap={4}>
            <Button component="a" href={hrefFor('dashboard')} variant="subtle" size="xs" data-testid="nav-dashboard">
                {t('dashboard')}
            </Button>
            <Button component="a" href={hrefFor('org')} variant="subtle" size="xs" data-testid="nav-org">
                {t('team')}
            </Button>
        </Group>
    )
}
