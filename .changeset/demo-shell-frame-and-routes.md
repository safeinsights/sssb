---
'@sssb/kit': minor
---

### The static demo renders your page frame and your pages

**Kind.** seam

**Action.** required

**What changed.** `DemoShell` (`@sssb/kit/demo-static/shell`) takes three new optional props.

- `frame` is your page frame, the component your server's protected layout renders around every page. Its props are
  the new type `AppFrameProps`, from the new subpath `@sssb/kit/components/app-frame`: `appName`, `tenantName`, `nav`,
  `bell`, `orgSwitcher`, `userMenu` and `children` (the page, with any banners above it). The shell renders it around
  every page of a signed-in person, SSSB's own screens included (team, profile, personal data). It leaves out what
  the server serves outside its protected layout: the welcome screen (the welcome route, `signin`, and a route that is
  no page), `security` and `accept-invite/…`.
  **With a `frame`, the shell adds nothing to `nav`: the operators' "Personal data requests" entry, which it adds to
  the nav of a shell with no frame, is then yours to put in your nav, as on the server.** With no `frame`, the shell
  shows its own header as before.
- `appRoute(route, person)` returns the screen for one of your own pages (an element), or `null` for a route that is
  not yours, which shows the welcome screen outside the frame, as the server's not-found page is. It is asked after
  SSSB's own routes, for a signed-in person no gate holds, both while the shell renders and at sign-in, before the
  world has signed the person in: use no hooks in it, and decide from the `route` and `person` it is given. `matchHashRoute(pattern, route)`, new in
  `@sssb/kit/demo-static/hash-route`, reads a route: `matchHashRoute('tickets/:id', route)` gives
  `{ params: { id }, search }` or `null`.
- `notificationHref(item)` gives the bell's link for a notification of your own kinds: a hash link, `null` for none,
  or `undefined` to leave the kind to SSSB.

SSSB's own routes now ignore a query (`#/profile?from=menu` is the profile), and the security page offers a
signed-in person a link back to the dashboard, as the server's does.

**Signing in at a page now lands on that page,** as the server's `signin?returnTo=` does. That works when the page is
one of SSSB's routes, or one your `appRoute` renders; anywhere else, signing in still lands on the dashboard. A
reloaded demo starts signed out, so this is how a page's address survives a reload. `DemoWorld`'s `signIn` and
`verifySignIn` take the route to land on as an optional last argument.

**To adopt.** First, an app whose static-demo tests sign in at a page's address (say at `#/profile`) and then expect
the dashboard changes them to expect that page, which is where the person now lands; and one whose tests open one of
SSSB's routes with a query (`#/profile?from=menu`) and expect the welcome screen now finds the page. An app with no such
test has nothing to do. Then, optionally: to show your own layout in the static demo, give `DemoShell` the frame your server renders:
`<DemoShell frame={AppFrame} … />`, where `AppFrame` is your component taking `AppFrameProps`, declared at module
level. If an operator should reach the personal-data requests page, add that entry to your nav. To give your pages
deep links, pass `appRoute`:
`appRoute={(route, person) => { const m = matchHashRoute('tickets/:id', route); return m ? <TicketScreen id={m.params.id} /> : null }}`.

**Now deletable.** A copy or fork of `DemoShell` kept to change the layout, and app pages kept inside the dashboard
slot with in-memory navigation.
