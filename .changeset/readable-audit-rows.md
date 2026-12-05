---
'@sssb/kit': minor
---

### Audit rows you can show as one line: which job ran, labels for SSSB's verbs, and actor names

**Kind.** seam

**Action.** optional

**What changed.** SSSB's audit rows now say which thing they acted on, in the row's `detail`: `schedule.fired` the
`jobKind` and the fired job's `jobId`, `schedule.disabled` the `jobKind`, `webhook.delivered` and `webhook.dead` the
`eventKind` and `endpointId` (with `attempts` where a delivery was tried, and a death's `reason`), and `membership.invited` the `role` offered.
Rows written before the upgrade stay as they were. Two new subpaths make a row one readable line:
`@sssb/kit/core/audit` (`describeAuditEvent`, with `auditActionLabel`, `auditWhich`, `auditActorLabel`,
`resolveAuditActor` and `auditActorsOf` beside it, and `FRAMEWORK_AUDIT_ACTIONS`) labels SSSB's verbs from the
framework catalog's new `auditTrail` namespace, in English and Spanish, and your own verbs from your catalog's
`auditActions` namespace; `@sssb/kit/server-lib/audit-actors` (`loadAuditActors`) names actors from the members of the
session's own org, after it authorizes reading that team's member list. An erased person's pseudonym is never looked
up, and the line says "An erased person" without printing it.

**To adopt.** Nothing breaks unless your app's catalog already has a top-level `auditTrail` namespace, which is now
SSSB's: the conformance suite's `i18n-partition` check fails on it, so rename yours. To show your trail, read your
org's `audit_events` rows inside `db.withTenant()` after authorizing, then
`const actors = await loadAuditActors({ db, auth }, user)` (it throws `ForbiddenError` for a person who may not read
the team's member list: check `canInActiveOrg(user, 'read', 'Membership')` first and pass `null` for them) and
`describeAuditEvent(await getTranslations(), { orgId, actorUserId, action, detail }, actors)` for each row, with a
translator that has no namespace. Label your own verbs, as plain text with no ICU arguments, under `auditActions` in
`messages/en.json` and `messages/es.json` (`"auditActions": { "item": { "archived": "archived an item" } }`) and add
`'auditActions'` to `APP_NAMESPACES` in `src/app-config/messages.ts`. If your routes record `job.submitted` or
`agreement.accepted`, add `detail: { jobKind: kind }` and `detail: { version: agreement.version }` so those rows say
which.

**Now deletable.** A hand-written map from audit verbs to display text for SSSB's own verbs, and a lookup of each
audit actor's id against the identity provider.
