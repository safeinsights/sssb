'use client'

import { Box, Burger, Drawer } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import type { AppFrameProps } from '@sssb/kit/components/app-frame'
import { AppHeader } from '@sssb/kit/components/app-header'

/**
 * This app's page frame, a sidebar layout: the header across the top, the nav in a column at the side from Mantine's
 * `md` breakpoint up, the page beside it. The server's protected layout renders it through
 * `src/app/[locale]/(protected)/frame-glue.tsx`, and the static demo passes it to `DemoShell` as `frame`
 * (`src/demo-static/app.tsx`), so both show the same layout from this one file (safeinsights/sssb#514; SSSB's recipe on
 * page layouts walks through it).
 *
 * Below `md` the column is hidden and a burger in the header opens the nav in a drawer, so a closed menu leaves no
 * hidden links in the tab order. There is one landmark of each kind: `AppHeader` is the header, the column (or the
 * drawer) is the nav, and the page's screen is the main.
 */
export function AppFrame({ appName, tenantName, nav, bell, orgSwitcher, userMenu, children }: AppFrameProps) {
    const t = useTranslations('nav')
    const [opened, setOpened] = useState(false)
    return (
        <>
            <AppHeader
                appName={appName}
                tenantName={tenantName}
                nav={
                    <Burger
                        opened={opened}
                        onClick={() => setOpened((was) => !was)}
                        hiddenFrom="md"
                        size="sm"
                        aria-label={t('menu')}
                        aria-expanded={opened}
                        data-testid="app-menu-burger"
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
            <Box style={{ display: 'flex', alignItems: 'stretch' }}>
                <Box
                    component="nav"
                    aria-label={t('label')}
                    visibleFrom="md"
                    w={200}
                    p="xs"
                    style={{ flexShrink: 0, borderInlineEnd: '1px solid var(--mantine-color-gray-3)' }}
                    data-testid="app-sidebar"
                >
                    {nav}
                </Box>
                <Box style={{ flex: 1, minWidth: 0 }}>{children}</Box>
            </Box>
            <Drawer opened={opened} onClose={() => setOpened(false)} size={260} title={t('label')}>
                {/* Choosing a page closes the drawer. */}
                <Box
                    component="nav"
                    aria-label={t('label')}
                    onClick={() => setOpened(false)}
                    data-testid="app-drawer-nav"
                >
                    {nav}
                </Box>
            </Drawer>
        </>
    )
}
