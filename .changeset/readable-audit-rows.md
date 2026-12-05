---
'@sssb/kit': minor
---

### Audit rows you can show as one line: which job ran, labels for SSSB's verbs, and actor names

**Kind.** seam

**Action.** optional

**What changed.** SSSB's audit rows now say which thing they acted on: `schedule.fired` and `schedule.disabled` carry
the `jobKind` (and the fired job's `jobId`), `webhook.delivered` and `webhook.dead` the `eventKind`, `endpointId` and
`attempts` (and a death's `reason`), and `membership.invited` the `role` offered, in the row's `detail`. Rows written
before the upgrade stay as they were. Two new subpaths make a row one readable line: `@sssb/kit/core/audit`
(`describeAuditEvent`, with `auditActionLabel`, `auditWhich`, `resolveAuditActor` and `auditActorsOf` beside it, and
`FRAMEWORK_AUDIT_ACTIONS`) labels SSSB's verbs from the framework catalog's new `auditTrail` namespace, in English and
Spanish, and your own verbs from your catalog's `auditActions` namespace; `@sssb/kit/server-lib/audit-actors`
(`loadAuditActors`) names actors from the members of the session's own org, after it authorizes reading that team's
member list. An erased person's pseudonym comes back unchanged and is never looked up.

**To adopt.** Nothing breaks unless your app's catalog already has a top-level `auditTrail` namespace, which is now
SSSB's: the conformance suite's `i18n-partition` check fails on it, so rename yours. To show your trail, read your
org's `audit_events` rows inside `db.withTenant()` after authorizing, then
`const actors = await loadAuditActors({ db, auth }, user)` and
`describeAuditEvent(await getTranslations(), { orgId, actorUserId, action, detail }, actors)` for each row. Label
your own verbs under `auditActions` in `messages/en.json` and `messages/es.json` (`"auditActions": { "item": {
"archived": "archived an item" } }`) and add `'auditActions'` to `APP_NAMESPACES` in `src/app-config/messages.ts`. If
your routes record `job.submitted` or `agreement.accepted`, add `detail: { jobKind: kind }` and
`detail: { version: agreement.version }` so those rows say which.

**Now deletable.** A hand-written map from audit verbs to display text for SSSB's own verbs, and a lookup of each
audit actor's id against the identity provider.
