---
'@sssb/kit': patch
'@sssb/create': patch
---

### The generated app's page frame, one component in both hosts

**Kind.** scaffold

**Action.** optional

**What changed.** The generated app's signed-in page frame is one component, `src/components/app-frame.tsx`, taking
`AppFrameProps` (`@sssb/kit/components/app-frame`). The protected layout renders it through its client glue,
`src/app/[locale]/(protected)/frame-glue.tsx`, which replaces `header-glue.tsx` and now takes the page as `children`.
The static demo passes the same component to `DemoShell` as `frame` (`src/demo-static/app.tsx`). A layout change,
such as a sidebar, is now one edit that both hosts show. The frame has no bell, because the generated app's server
shows no notifications, so the static demo no longer shows one either. The app guide's UI section states the rule,
and SSSB's Claude Code command `/sssb:new-notification-kind` names the frame.

**To adopt.**

1. Add `src/components/app-frame.tsx`, a component taking `AppFrameProps` that lays out the parts your header uses today
   (`appName`, `tenantName`, `nav`, `bell`, `orgSwitcher`, `userMenu`) and renders `children` below them. With
   `AppHeader`, pass `orgSwitcher` and `userMenu` together as its `controls`.
2. Have your protected layout's client glue render `<AppFrame …>{children}</AppFrame>`, and have the layout pass it
   the page and its banners as children instead of rendering them after the header.
3. Pass the same component to `DemoShell`: `<DemoShell frame={AppFrame} … />`. With a frame, `DemoShell` adds no
   operators' personal-data entry to your nav, so put it in your nav yourself if your app has that page.

A frame that leaves `AppHeader` out keeps `data-testid="active-tenant"` on the tenant's name, which the generated
app's e2e specs read. With a frame, the static demo's security page carries no header, as the server's never has: a
static-demo spec that opens the user menu there goes back to the app first (its `security-home` link).

**Now deletable.** A static-demo layout kept by hand beside the server's (a second header or sidebar written for
`DemoShell`), and a header glue that renders the header next to the page instead of around it.
