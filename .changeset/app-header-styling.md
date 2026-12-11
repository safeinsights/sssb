---
'@sssb/kit': patch
---

### `AppHeader` restyles without `!important`

**Kind.** seam

**Action.** optional

**What changed.** `AppHeader` (`@sssb/kit/components/app-header`) no longer renders Mantine's `Group` and `Text`, so
no Mantine class competes with an app's stylesheet, layered or not. It takes new props, each of which restyles it
without `!important`:

- `bg`, `p`, `px` and `py` replace the root's background and padding, including a responsive value, and `c` sets its
  colour (the tenant's name keeps its own).
- `styles` sets inline styles on a part, and `style` on the root. These apply over everything the header sets on that
  part, its flex layout included.
- `classNames` adds a class to a part.
- `bare` (`true`, or a list of parts) removes the header's own look from those parts: the background, padding, gaps,
  the name's weight, and the tenant's size, line height and colour. Their classes then decide it.

The parts are `root`, `brand`, `appName`, `tenant` and `actions` (the type `AppHeaderPart`; the props type is
`AppHeaderProps`). Each part carries `data-part`, and the root also carries `data-sssb-app-header`. With none of
these props the header looks as before. The name and tenant are now `span` elements, where they were `p`.

**To adopt.** To restyle the header, pass props instead of overriding its inline styles from a stylesheet. For
example, `<AppHeader bg="dark.7" … />`, or `<AppHeader bare className={classes.header} … />` for a header your own
classes style alone, or `<AppHeader bare={['appName']} classNames={{ appName: classes.brand }} … />` for one part. A
test or stylesheet that selected the name or tenant as a `p` selects `[data-part="appName"]` or `[data-part="tenant"]`
instead.

**Now deletable.** Global CSS that uses `!important` to override `AppHeader`'s background, padding or text styles.
