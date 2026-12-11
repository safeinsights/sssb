# Recipe: your page layout, the same on the server and in the static demo

Your app wants its own layout: a sidebar, a different header, a nav in another place. It has two hosts that show
it. The server renders a signed-in page under `apps/<app>/src/app/[locale]/(protected)/layout.tsx`. The single-file
static demo renders the same screens through `DemoShell` (`@sssb/kit/demo-static/shell`). Write the layout twice and
the two drift. This page says how to write it once.

Both of SSSB's apps are built this way:

- **The starter** (`apps/starter`): a frame of `AppHeader` and the page.
- **The showcase** (`apps/showcase`): a sidebar layout with a nav column, the shape this page builds.

## 1. One frame component, two hosts

The signed-in frame is one component of your app, `apps/<app>/src/components/app-frame.tsx`, taking `AppFrameProps` from
`@sssb/kit/components/app-frame`:

| Part          | What it is                            |
| ------------- | ------------------------------------- |
| `appName`     | the product's name, from your catalog |
| `tenantName`  | the signed-in person's tenant         |
| `nav`         | your primary nav                      |
| `bell`        | the notification bell                 |
| `orgSwitcher` | the switch between the person's teams |
| `userMenu`    | profile, security, sign out           |
| `children`    | the page, with any banners at its top |

The frame lays the parts out. It does not build them: each host builds them, and hands them over.

- **On the server**, the protected layout renders the frame through its client glue,
  `apps/starter/src/app/[locale]/(protected)/frame-glue.tsx`. The glue builds the parts: the org switcher posts to your
  route, the menu loads pages or, in real mode, signs out through the provider's client (`RealUserMenu`, which the
  layout builds), and the bell polls your notifications route. It passes the page as `children`. The layout already
  hands JSX to a `'use client'` glue, so the authorization scan's page rules see nothing new.
- **In the static demo**, your composition root passes the same component to `DemoShell` as `frame`
  (`apps/starter/src/demo-static/app.tsx`). The shell builds the same parts from its simulated world.

Declare the frame at module level. `DemoShell` renders it as a component, and a new function each render remounts the
page.

**Which pages are framed.** The frame wraps every page of a signed-in person, SSSB's own screens included (team,
profile, personal data). It leaves out what the server serves outside its protected layout:

- the welcome screen: the welcome route, sign-in, and a route that is no page, as the server's not-found page is;
- accepting an invitation;
- the security page.

The security page stays bare for a reason. A session pending a second factor reaches it, and a frame that appeared
around it once that session passed its factor would remount the screen and drop its link back to where the person was
going (safeinsights/sssb#543).

## 2. A sidebar

`apps/showcase/src/components/app-frame.tsx` is a sidebar frame in about forty lines:

- Mantine's `AppShell`, with the header across the top, the nav in `AppShell.Navbar` and the page in `AppShell.Main`.
- **`mode="static"`**. `AppShell`'s default, `fixed`, pins the header and the sidebar to the viewport. Both hosts put
  the Simulator panel beside your page, and a fixed header or sidebar would sit over it. In `static` mode the sections
  flow with the page.
- Below a breakpoint (`navbar={{ breakpoint: 'md', collapsed: { mobile: !opened } }}`) the sidebar folds away. A
  `Burger` in the header opens it (`hiddenFrom="md"`, its accessible name from your catalog), and choosing a page folds
  it again.
- `AppHeader` still draws the header row, given `bg="transparent"` so the shell's header shows through; its `nav` slot
  holds the burger. The section on restyling `AppHeader` below covers what else it takes.

For a responsive top nav instead of a sidebar, the same pieces apply. Show the full nav from a breakpoint up
(`visibleFrom`), and below it a `Burger` that opens the nav in a `Drawer` (`hiddenFrom`). Mantine's breakpoints and its
`visibleFrom`/`hiddenFrom` props work the same in both hosts, since the demo is the same React app.

A layout adds code to the single-file demo, which has a byte budget per app (`pnpm check:demo-size`). The showcase's
sidebar cost about 31 KB. Raise your budget for a feature, in a commit of its own, with the reason where your app
records its budget.

## 3. A nav written once

The nav is a part, so it is wired per host, but it is written once. `apps/showcase/src/components/app-nav.tsx` is a
router-agnostic component that names pages by path and navigates through one callback:

```tsx
<AppNav onNavigate={(target) => window.location.assign(`/${locale}/${target}`)} />   // the server's glue
<AppNav onNavigate={go} />                                                             // the static demo
```

`go` is `@sssb/kit/demo-static/hash-route`'s. The paths are the same strings in both hosts (`dashboard`, `org`,
`personal-data`), so the one line above is all that differs.

With a `frame`, `DemoShell` adds nothing to your nav. It adds the operators' "Personal data requests" entry only to a
shell with no frame. If your app has that page, offer the entry in your nav, as the server's does; the demo's world
says who may use it (`world.personalData.isOperator`).

The frame is given no route. A nav that marks the current page reads it in each host, from the pathname or from
`useHashRoute`, and passes it in as a prop. A route in `AppFrameProps` would be a path in one host and a hash in the
other.

## 4. Your pages in the demo

A page of yours under `(protected)` has its server route file. Its twin in the demo is `DemoShell`'s `appRoute`, which
returns the screen for a route, or `null` for one that is not yours. Read the route with `matchHashRoute`, from
`@sssb/kit/demo-static/hash-route`:

```tsx
appRoute={(route) => {
    const match = matchHashRoute('tickets/:id', route)
    if (!match) return null
    const ticket = tickets.find((t) => t.id === match.params.id)
    return ticket ? <TicketScreen ticket={ticket} /> : <NotFoundScreen />
}}
```

`DemoShell` calls `appRoute` in two places:

- while it renders, for a signed-in person no gate holds, after SSSB's own routes (an app route cannot shadow
  `profile`);
- at sign-in, from an event handler, to learn whether the person can land on the route they signed in at. The world has
  not signed them in yet at that point.

So use no hooks in it, and decide from the `route` and the `person` it is given. For a record that is missing, answer a
not-found screen, not `null`. A `null` shows the welcome screen, which is for a route that is no page at all.

**Deep links and reloads.** The demo's world lives in memory, so a reload starts signed out. Signing in at a page's
address lands on that page, as the server's `signin?returnTo=` does, when the page is SSSB's or one your `appRoute`
renders. Anywhere else the person lands on the dashboard. So `#/tickets/<id>` survives a reload for a record the seed
creates, whose id is the same on every load; a record made during the visit is gone after the reload.

`appRoute` is for signed-in pages. A public page of yours, which the server serves outside `(protected)`, has no twin
in the demo yet.

## 5. The bell

`bell` is always handed to the demo's frame, built from the world's notifications. Render it in your frame only if your
server's glue passes one too. Otherwise the demo shows a bell your server lacks: the starter's frame leaves it out
because its server shows no notifications (safeinsights/sssb#565).

The bell's links come from `NotificationBell`'s `hrefFor` on the server, in your glue. In the demo they come from
`DemoShell`'s `notificationHref`: a hash link for one of your kinds, `null` for none, or `undefined` to leave the kind to
SSSB.

## 6. Restyling `AppHeader`

`AppHeader` (`@sssb/kit/components/app-header`) renders plain elements with no Mantine component class. Mantine's
stylesheet is unlayered, so its classes would beat yours if your CSS sits in a layer, as the starter's does. You
restyle it without `!important`:

- `bg`, `p`, `px` and `py` replace the root's background and padding (responsive values too), and `c` sets its colour;
- `styles` sets inline styles on a part, over everything the header sets there, its flex layout included; `style` does
  the same on the root;
- `classNames` adds a class to a part. The header's look is inline, so a part your class should style is `bare`:
  `bare` drops the look from every part, and `bare={['appName']}` from that part alone.

The parts are `root`, `brand`, `appName`, `tenant` and `actions`, each marked `data-part`, with the root marked
`data-sssb-app-header`. A stylesheet can select them, and a test can too.

A frame that leaves `AppHeader` out shows the tenant's name itself. Keep `data-testid="active-tenant"` on it, because
the generated app's e2e specs read it.

## 7. Checking the two hosts

The starter's specs check the frame in both hosts with one assertion list:

- `apps/starter/tests/page-frame.ts` (`expectPageFrame`) holds the list;
- `apps/starter/tests/e2e/page-frame.spec.ts` calls it on the server;
- `apps/starter/tests/demo-static/page-frame.spec.ts` calls it in the static demo.

A change to the frame changes that one list, and a host that hands the frame different parts fails its spec.

The security page is outside the frame in both hosts. So a spec that signs out from it goes back to the app first,
through its `security-home` link, and opens the user menu there.

## What stays per host

- The wiring of each part: what the bell polls, where the menu signs out, how the nav navigates.
- Which pages exist. The demo serves all of SSSB's own pages, while your server mounts only those you route, the
  operators' personal-data pages included.
- The Simulator: its panel and its first-visit hint sit beside your frame on both hosts, outside it. Placing the hint
  is safeinsights/sssb#544.
