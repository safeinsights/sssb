---
'@sssb/kit': minor
---

### A team's audit list: who may read it, its query, and its seam

**Kind.** seam

**Action.** optional

**What changed.** The kit's audit list (safeinsights/sssb#473): who may read it, its query and its seam. Its page and
its screen are entries of their own in this release ("A team's audit list: one page, …" and "A team's audit list: the
screen").

- **A new framework subject, `AuditEvent`.** One org's audit trail. Its admins and staff may read it, operators through
  the staff org, and nobody else; no machine, and nothing but a read. `BASE_SUBJECT_TYPES`
  (`@sssb/kit/core/abilities`) is new too: SSSB's own subjects, `AuditEvent` among them, which `AppSubjectType` may
  not name.
- **The query:** `listAuditEvents` and `listAuditActorIds` (`@sssb/kit/db/audit-list`). They read one org's trail
  newest first, with filters and a resolved search, and never list a person's own copy of their data.
- **The authorization:** `authorizeAuditList` and `auditListSubjectFor` (`@sssb/kit/server-lib/audit-list`).
  `authorizeAuditList` authorizes the session's read, then returns the scope the query reads in. That scope is the
  session's own tenant and org, never one a request names.
- **The pure half** (`@sssb/kit/core/audit-list`): verb groups, the query a page holds in its URL
  (`parseAuditListQuery`, `auditListQueryString`), what a row becomes on its way to a browser (no actor id, no erased
  person's pseudonym), and the in-memory filter a static demo uses.
- **Day bounds.** `zonedDayStart`, `zonedDayEnd` and `isFilterDay` (`@sssb/kit/core/time-zone`) turn a day in a zone
  into instants.
- **A new framework catalog namespace, `auditList`.**
- **A new conformance check, `audit-seam`.**

The audit seam (`src/app-config/audit.ts`) takes two optional exports, `auditVerbGroups` and `auditListSubject`. An app
that exports neither needs no change. Three things now break an app's build or its conformance suite, each only where
the app already has it:

- `AppSubjectType` naming one of SSSB's subjects fails to compile in `@sssb/kit/core/abilities`. An `AuditEvent` of
  the app's own would otherwise be decided by SSSB's rule.
- An app catalog namespace named `auditList` fails `i18n-partition`.
- Code of the app's that is exhaustive over `SubjectType` (a `Record<SubjectType, …>`, or a `switch` checked with
  `never`) needs a case for `AuditEvent`.

**To adopt.** Your build or your conformance suite breaks on this release only if your app has one of these three.
Check for each before you upgrade:

- Your `AppSubjectType` names `AuditEvent`, or another of SSSB's subjects. Rename yours.
- Your catalog has an `auditList` namespace. Rename it.
- Code of yours is exhaustive over `SubjectType`. Add a case for `AuditEvent`.

With none of them, nothing is required. To show the list:

- You run a fixed org source (`params.auth.orgSource: 'fixed'`) and will show the list. `AuditEvent` admits no one
  there, so export the subject the list is read on, one of your own that your `appAbilityRules` grant to your admins:
  `export const auditListSubject: AuditListSubjectOf = (user) => ({ type: 'Desk', orgId: user.orgSlug })`, with
  `AuditListSubjectOf` from `@sssb/kit/core/audit-list`. The `audit-seam` check fails it if it admits a person of role
  `none` or `restricted` that you have not granted.
- You want your verbs grouped in the list's filter. Export
  `auditVerbGroups = { tickets: ['ticket.created', 'ticket.assigned'] } satisfies AuditVerbGroups<AppAuditAction>`
  (`AuditVerbGroups` from `@sssb/kit/core/audit-list`), and label each group in every locale under
  `auditGroups.<id>`, a namespace you register in `APP_NAMESPACES`.
- Add its route and its page: the two entries named above say how.
