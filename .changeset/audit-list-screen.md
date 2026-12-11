---
'@sssb/kit': patch
---

### A team's audit list: the screen

**Kind.** seam

**Action.** optional

**What changed.** `AuditListScreen` (`@sssb/kit/components/audit-list-screen`) shows the page `loadAuditPage` returns
(safeinsights/sssb#473): each row's actor, verb and which, its time in the display zone, and your hook's line and
link, with filters for the group, the person, a range of days and a search, and "Show more". It is router-agnostic and
fetches nothing: your glue holds the filters in the URL (`parseAuditListQuery`, `auditListQueryString`) and calls your
route. The filters apply when the form is submitted. `canReadAuditList(user)` (`@sssb/kit/server-lib/audit-list`) says
without throwing whether a person may read the list, on the same subject `authorizeAuditList` checks, for a page's
redirect and a link you offer only to those who may. The static demo shows its team activity at `#/org/activity`,
linked from its team page.

**To adopt.** Add a page for your team's activity:

1. `auth.getCurrentUser()`, redirect a signed-out person; redirect anyone `canReadAuditList(user)` refuses.
2. `authorize(user, user.orgSlug, 'read', auditListSubjectFor(user))`.
3. `parseAuditListQuery(await searchParams)`, replacing an `invalid` URL with the plain one.
4. A `'use client'` glue that renders `AuditListScreen`, fetches your route (see the release note for `loadAuditPage`)
   with the query, `tz` (`useDisplayTimeZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone`) and the cursor,
   and on a query change replaces the URL with `auditListQueryString(query)`.

Under a fixed org source (`params.auth.orgSource: 'fixed'`) your team page is closed to most people, so offer the
link to this page from your own header, to those `canReadAuditList(user)` admits.

Label your own verbs in `auditActions` and your groups in `auditGroups`, in every locale.

**Now deletable.** An app's own activity screen and its filter and paging components.
