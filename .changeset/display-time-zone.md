---
'@sssb/kit': minor
---

### A layered display time zone

**Kind.** seam

**Action.** optional

**What changed.** SSSB shows times in a display time zone, with the zone's short name ("Dec 5, 2026, 12:30 PM CST"): the
person's own (an IANA name, or "use my browser's zone"), else their team's, else the deployment's
(`params.ui.timeZone`); with none set, every time renders exactly as before. SSSB's screens and the Simulator read it
(emails, notification copy and schedule summaries keep their UTC days and times: safeinsights/sssb#460), and SSSB's
next-intl request config gives it to next-intl as `timeZone`. Storage stays UTC. Four subpaths are new:
`@sssb/kit/core/time-zone` (`isIanaTimeZone`, `resolveDisplayTimeZone`, `formatInstant`),
`@sssb/kit/components/time-zone` (`DisplayTimeZoneProvider`, `useDisplayTimeZone`, `TimeZoneSelect`, `OrgTimeZoneCard`),
`@sssb/kit/server-lib/display-time-zone` (`DisplayTimeZone`, `requestDisplayTimeZone`) and `@sssb/kit/db/org-time-zone`
(`setOrgTimeZone`, `orgTimeZone`). `AuthUser` carries an optional `timeZone`, and `ProfileUpdate` takes one (`null` or
`''` clears it); SSSB's auth adapters keep it beside the locale. `ProfileScreen` shows a time zone field when
`initial.timeZone` is given. A team admin's change is audited as `org.time-zone-set`.

**To adopt.** In the locale layout, wrap what sits inside `NextIntlClientProvider` in `DisplayTimeZone`:

```tsx
import { DisplayTimeZone } from '@sssb/kit/server-lib/display-time-zone'

;<NextIntlClientProvider>
    <DisplayTimeZone>
        <MantineProvider theme={theme}>…</MantineProvider>
    </DisplayTimeZone>
</NextIntlClientProvider>
```

Without it SSSB's screens keep their old zones (the request config still sets next-intl's). To let a person choose, pass
`timeZone: user.timeZone ?? ''` in `ProfileScreen`'s `initial` and send its values to `auth.updateProfile` as they are:
`''`, the screen's "none of my own", clears the person's zone, as `null` does. To let a team's admins choose, add a
route that authorizes `authorize(user, user.orgSlug, 'update', { type: 'Org', orgId: user.orgSlug })` and calls
`setOrgTimeZone(db, { tenantId, orgId, timeZone, actorUserId: user.id })`, with `tenantId` from `tenantIdForSlug(db,
user.tenantSlug)` (`@sssb/kit/db/tenant-lookup`) and `orgId` from `orgIdForSlug(db, tenantId, user.orgSlug)`
(`@sssb/kit/db/org-lookup`), and render `OrgTimeZoneCard` for them. Under a fixed org source the ordinary rule admits no
one to update the `Org`: authorize on a subject of your own. An auth adapter of your own may leave `timeZone` out of
`AuthUser`; one that takes it reads `''` as a clear, as `null`, since that is what `ProfileScreen` sends for "none of my
own". If your catalogs have a top-level `timeZone` namespace of your own, rename it: the name is now the framework's,
and the conformance suite's `i18n-partition` check fails an app namespace that takes a framework name.

**Now deletable.** A hand-rolled `Intl.DateTimeFormat` with a hardcoded `timeZone` around SSSB's times.
