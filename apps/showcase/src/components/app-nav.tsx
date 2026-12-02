'use client'

import { Button, Group } from '@mantine/core'
import { useTranslations } from 'next-intl'

/** Router-agnostic primary nav shown to every signed-in user (ADR-0006). */
export function AppNav({
    onNavigate,
    showPersonalData = false,
}: {
    onNavigate: (target: 'dashboard' | 'org' | 'personal-data') => void
    /** The operators' personal-data page: offered only to the people who may use it. */
    showPersonalData?: boolean
}) {
    const t = useTranslations('nav')
    return (
        <Group gap="xs">
            <Button variant="subtle" size="xs" data-testid="nav-dashboard" onClick={() => onNavigate('dashboard')}>
                {t('dashboard')}
            </Button>
            <Button variant="subtle" size="xs" data-testid="nav-org" onClick={() => onNavigate('org')}>
                {t('org')}
            </Button>
            {showPersonalData ? (
                <Button
                    variant="subtle"
                    size="xs"
                    data-testid="nav-personal-data"
                    onClick={() => onNavigate('personal-data')}
                >
                    {t('personalData')}
                </Button>
            ) : null}
        </Group>
    )
}
