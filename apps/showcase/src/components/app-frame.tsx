'use client'

import { AppShell, Burger } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import type { AppFrameProps } from '@sssb/kit/components/app-frame'
import { AppHeader } from '@sssb/kit/components/app-header'

/**
 * This app's page frame, a sidebar layout: the header across the top, the nav in a column at the side, the page beside
 * it. The server's protected layout renders it through `src/app/[locale]/(protected)/frame-glue.tsx`, and the static
 * demo passes it to `DemoShell` as `frame` (`src/demo-static/app.tsx`), so both show the same layout from this one file
 * (safeinsights/sssb#514; the recipe is `docs/recipes/app-layout.md`).
 *
 * `AppShell` runs in `static` mode: its default, `fixed`, pins the header and the sidebar to the viewport, where they
 * would cover the Simulator panel that sits beside the page on both hosts. Below Mantine's `md` breakpoint the sidebar
 * folds away behind a burger in the header, and choosing a page folds it again.
 */
export function AppFrame({ appName, tenantName, nav, bell, orgSwitcher, userMenu, children }: AppFrameProps) {
    const t = useTranslations('nav')
    const [opened, setOpened] = useState(false)
    return (
        <AppShell
            mode="static"
            header={{ height: 56 }}
            navbar={{ width: 200, breakpoint: 'md', collapsed: { mobile: !opened } }}
        >
            <AppShell.Header>
                <AppHeader
                    appName={appName}
                    tenantName={tenantName}
                    bg="transparent"
                    nav={
                        <Burger
                            opened={opened}
                            onClick={() => setOpened((was) => !was)}
                            hiddenFrom="md"
                            size="sm"
                            aria-label={t('menu')}
                        />
                    }
                    bell={bell}
                    controls={
                        <>
                            {orgSwitcher}
                            {userMenu}
                        </>
                    }
                />
            </AppShell.Header>
            <AppShell.Navbar p="xs" onClick={() => setOpened(false)} data-testid="app-sidebar">
                {nav}
            </AppShell.Navbar>
            <AppShell.Main>{children}</AppShell.Main>
        </AppShell>
    )
}
