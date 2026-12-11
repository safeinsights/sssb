import type { AppFrameProps } from '@sssb/kit/components/app-frame'
import { AppHeader } from '@sssb/kit/components/app-header'

/**
 * This app's page frame: what surrounds every signed-in page. The server's protected layout renders it through
 * `src/app/[locale]/(protected)/frame-glue.tsx`, and the static demo passes it to `DemoShell` as `frame`
 * (`src/demo-static/app.tsx`), so a change to the layout here, a sidebar say, shows the same in both. Each host wires
 * the parts it hands over; this file only lays them out, so it stays router-agnostic like every screen. SSSB's recipe
 * on page layouts, in its repository, builds a sidebar frame and says what to keep in step.
 *
 * No bell: this app's server shows no notifications yet. When it does, render `bell` here.
 */
export function AppFrame({ appName, tenantName, nav, orgSwitcher, userMenu, children }: AppFrameProps) {
    return (
        <>
            <AppHeader
                appName={appName}
                tenantName={tenantName}
                nav={nav}
                controls={
                    <>
                        {orgSwitcher}
                        {userMenu}
                    </>
                }
            />
            {children}
        </>
    )
}
