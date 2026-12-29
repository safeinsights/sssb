---
'@sssb/kit': patch
---

### The static demo's notices keep to their tenant and the world's clock

**Kind.** seam

**Action.** optional

**What changed.** In the static demo a notice could reach another tenant's people where both held a team of one slug: `world.notifyAdminsOf`, `world.notifyMemberOf`, a job's end, an invitation, an erasure's hold notice and a team's digest now keep to one tenant. `notifyAdminsOf` and `notifyMemberOf` tell the team in the tenant on screen, or, when it has no team of that slug, the one tenant that does. Inside `onJobCompleted` they tell the job's own tenant, and a preset step's `notifyMemberOf` the tenant of the team it names. A notice, its email and its text message, an invitation's email and the time a notice was read are now dated by the world's clock, as the audit trail is, and the Mail tab's unread marks survive a reset of the clock. `MailItem` (`@sssb/kit/components/simulator/mail-app`) takes an optional `unread`.

**To adopt.** Nothing, unless two of your tenants hold a team of one slug and your demo's own code tells the team of the tenant that is not on screen: name it, `world.notifyAdminsOf(orgSlug, kind, payload, undefined, { tenantSlug })`.
